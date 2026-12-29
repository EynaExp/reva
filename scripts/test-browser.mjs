import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { testInspector } from './test-inspector.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.REVA_BROWSER_OUTPUT || '/tmp/opencode';
fs.mkdirSync(output, { recursive: true });
const work = fs.mkdtempSync(path.join(output, 'reva-browser-fix-'));
process.env.REVA_DATA_DIR = path.join(work, 'data');
// This fixture reloads assets and sessions in bursts; security tests cover throttling.
process.env.REVA_DISABLE_RATE_LIMIT = '1';
const { app, sessions, jobManager } = await import(root + '/server/index.js');
const { createSession, listUsers, addUser, getSkills } = await import(root + '/server/auth.js');
const { addServer } = await import(root + '/server/aiServers.js');
const { setServerLlmDefaults } = await import(root + '/server/qa.js');
const { runLeanreaTool } = await import(root + '/server/leanreaTools.js');
const { createSandbox, removeSandbox } = await import(root + '/server/container.js');
const { preserveSessionFiles } = await import(root + '/server/sessionFiles.js');
const report = { assertions: [], layouts: [], errors: [], externalRequests: [] };
const modelPickerUser = addUser({ username: 'browser-model-user', password: 'browser-model-password', role: 'user', policy: { mode: 'allowed', allowedModels: ['assigned-model-one', 'assigned-model-two'], allowOwnKey: true } });
const modelPickerToken = createSession(modelPickerUser.id);
let mode = 'gate', release, finalReady;
let pauseGoalReview = false, releaseGoalReview;
let fixtureSessionId;
let entropyGraph = '', entropyPointCount = 0;
const waiting = new Promise(resolve => { finalReady = resolve; });
let counter = 0;
const upstream = http.createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  if (req.url === '/v1/models' && req.method === 'GET' && req.headers['x-api-key'] === 'browser-secret') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'browser-personal-model' }] }));
    return;
  }
  const body = JSON.parse(raw);
  if (body.messages?.[0]?.content?.startsWith?.('REVA_INSPECTOR.')) {
    const prompt = body.messages[0].content;
    let content;
    if (prompt.includes('Map one security finding')) {
      const input = JSON.parse(body.messages.at(-1).content);
      content = input.finding.text.includes('Legacy finding')
        ? '```json\n{"techniques":["T1059.001","T1059","T9999"],"rationale":"Fixture mapping."}\n```'
        : '{"techniques":["T1071.001"],"rationale":"Fixture mapping."}';
    } else {
      content = prompt.includes('Suggest clear') ? JSON.stringify([{ from: 'helper', to: 'showReady', reason: 'Prints Ready.' }])
        : prompt.includes('numbered candidates') ? JSON.stringify([{ index: 0, reason: 'Matched the requested output.' }])
        : prompt.includes('Rewrite') ? 'void showReady(void) { puts("Ready"); }' : 'Line 2 prints a message.';
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    return;
  }
  if (JSON.stringify(body).includes('REVA_COMPLETION_REVIEW')) {
    const reviewContent = (body.messages || body.input).at(-1).content;
    const activeGoals = JSON.parse(Array.isArray(reviewContent) ? reviewContent.map(part => part.text || '').join('') : reviewContent).activeGoals || [];
    if (pauseGoalReview && activeGoals[0]?.text === 'Verify the second checklist result') {
      await new Promise(resolve => { releaseGoalReview = resolve; });
    }
    const text = JSON.stringify({ status: 'complete', reason: 'The fixture evidence supports the answer.', next_action: '',
      goal_checks: activeGoals.map(goal => ({ id: goal.id, status: 'complete', reason: 'The fixture tool results support this goal.' })) });
    const response = req.url === '/v1/messages' ? { content: [{ type: 'text', text }] }
      : req.url === '/v1/responses' ? { output_text: text }
      : { choices: [{ message: { content: text } }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(response));
    return;
  }
  if (req.url === '/v1/messages' && req.headers['x-api-key'] === 'browser-secret') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ content: [{ type: 'text', text: 'Anthropic browser fixture' }] }));
    return;
  }
  if (req.url === '/v1/responses' && body.model === 'responses-browser-fixture') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'Responses browser fixture' }] }] }));
    return;
  }
  const finish = message => { if (res.writableEnded || res.destroyed) return; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ usage: { total_tokens: 10 }, choices: [{ message }] })); };
  if (mode === 'empty') return finish({ content: null });
  const lastUser = [...body.messages].reverse().find(message => message.role === 'user')?.content || '';
  if (/^map to mitre$/i.test(lastUser.trim())) {
    return finish({ content: '## MITRE ATT&CK Mapping\n\n| Technique | ID | Evidence | Confidence |\n| --- | --- | --- | --- |\n| Obfuscated Files or Information | T1027 | Strong result from helper | High |\n| Scheduled Task/Job: Scheduled Task | T1053.005 | Persisted fixture behavior | Moderate |' });
  }
  if (!body.messages.some(m => m.role === 'tool')) return finish({ content: 'Checking main and helper before verifying the result.<img src=x onerror="window.__activityXss=true">', tool_calls: ['main', 'helper'].map((name, i) => ({ id: `call_${i}`, type: 'function', function: { name: 'fixture_tool', arguments: JSON.stringify({ symbol: name }) } })) });
  const citation = body.messages.find(m => m.role === 'tool').content.match(/\[evidence:[^\]]+\]/)[0];
  const decisionMode = body.messages.some(message => message.role === 'system' && message.content.includes('DECISION_HELP_MODE:'));
  const decision = decisionMode ? `\n\n\`\`\`reva-decision\n${JSON.stringify({ question: 'How should we continue?', options: [
    { label: 'Review the patch', description: 'Inspect the diff before applying it.', reply: 'Show me the patch details.' },
    { label: 'Try the keygen', description: 'Test it against the authorized local sample.', reply: 'Test the keygen locally.' },
    { label: 'Explain both', description: 'Compare trade-offs without changing files.', reply: 'Compare these approaches.' },
  ] })}\n\`\`\`` : '';
  const artifactLink = `\n\nThe function \`helper\` at 0x00401010 prints "Ready".\n\nOutput file: [regme.patch](/api/sessions/${fixtureSessionId}/artifacts/a_fixture)`;
   const text = `# Verified answer ${++counter}\n\nFIXTURE_EVIDENCE ${citation}\n\n## Findings\n\n- **Strong result**\n- _Emphasis_ and ~legacy~\n\n1. First step\n2. Second step\n\n| Input | Status |\n| --- | --- |\n| Accepted | 0 |\n\n> Verified output\n\n\`\`\`c\nint main(void) { return 0; }\n\`\`\`\n\n[External](https://example.com)\n\n<img src=x onerror="window.xssExecuted=true"><script>window.xssExecuted=true</script>\n\n[Bad link](javascript:alert(1))${artifactLink}${entropyGraph}${decision}`;
  if (mode === 'gate') { release = () => { mode = 'normal'; finish({ content: text }); }; finalReady(); }
  else finish({ content: text });
});
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
const config = { provider: 'custom', model: 'primary', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: '' };
process.env.REVA_PERSONAL_LLM_ALLOWED_ORIGINS = new URL(config.baseUrl).origin;
addServer({ ...config, name: 'UI fixture provider', models: ['primary'], defaultModel: 'primary', active: true });
addServer({ ...config, name: 'UI Responses provider', apiMode: 'responses', defaultModel: 'responses-browser-fixture' });
setServerLlmDefaults(config);
let container, chrome, ws, listener;
function check(value, text) { if (!value) throw new Error(text); report.assertions.push(text); }
try {
  const binary = path.join(work, 'fixture');
  execFileSync('cc', ['-O0', '-g', '-o', binary, root + '/test/fixtures/argument-check.c']);
  const id = fixtureSessionId = randomUUID();
  container = await createSandbox({ sessionId: id, hostFilePath: binary, filename: 'fixture' });
  const recoveryFiles = await preserveSessionFiles(id, [{ hostFilePath: binary, relPath: 'fixture' }]);
  const user = listUsers().find(u => u.role === 'admin');
  sessions.set(id, { id, ownerId: user.id, filename: 'Renamed fixture', size: 4096, createdAt: new Date().toISOString(), container,
    files: container.files, recoveryFiles, analysis: { filename: 'fixture', files: container.files, targetPath: container.targetPath,
      functions: 'Key Functions (1):\n  0x401010 - helper', strings: '0x402000: Ready' }, availableTools: [{ name: 'fixture_tool' }], chatHistory: [],
     artifacts: [{ id: 'a_fixture', name: 'regme.patch', relPath: 'exports/regme.patch', root: 'work', size: 1024, description: 'Verified local patch', sha256: 'abcdef0123456789', createdAt: new Date().toISOString() }],
     findings: [
      { id: 'fixture-finding-metadata', text: 'Metadata fixture', status: 'hypothesis', severity: 'high', confidence: 84, location: 'main+0x10', reproduction: 'Use the fixture input', cwe: 'CWE-1234' },
      { id: 'fixture-finding-legacy', text: 'Legacy finding', status: 'verified' },
    ],
     mcp: { callTool: async (_name, args) => ({ text: args.symbol === 'helper'
       ? 'void helper(void) {\n    puts("Ready");\n    return;\n}' : 'FIXTURE_EVIDENCE ' + args.symbol }), close() {} } });
  const entropyResult = await runLeanreaTool(sessions.get(id), 'leanrea_entropy', { path: '/workspace/input/fixture', windowSize: 1024 });
  check(entropyResult.ok, `The entropy tool reads the real sandbox fixture: ${entropyResult.ok ? 'ok' : entropyResult.text}`);
  const entropyFence = entropyResult.text.match(/```reva-chart\n([^]*?)\n```/);
  entropyPointCount = JSON.parse(entropyFence[1]).series[0].points.length;
  entropyGraph = `\n\n${entropyFence[0]}`;
  listener = app.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  const base = `http://127.0.0.1:${listener.address().port}`;
  const token = createSession(user.id);
  const profile = fs.mkdtempSync(path.join(work, 'chrome-'));
  // Headless Chrome otherwise reports no pointing device, even after mouse events.
  chrome = spawn(process.env.CHROME_BIN || 'google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((resolve, reject) => {
    let buf = ''; chrome.stderr.on('data', data => { buf += data; const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (m) resolve(m[1]); }); chrome.on('error', reject); chrome.on('exit', code => reject(new Error(`Chrome exited with code ${code}`)));
  });
  ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0;
  const calls = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { calls.get(m.id)?.(m); calls.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') report.errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Network.requestWillBeSent' && /^https?:/.test(m.params.request.url) && !m.params.request.url.startsWith(base)) report.externalRequests.push(m.params.request.url);
  };
  const send = async (method, params = {}, sessionId) => {
    const value = await new Promise(resolve => { const id = ++sequence; calls.set(id, resolve); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
    if (value.error) throw new Error(JSON.stringify(value.error));
    return value.result;
  };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const tab = (method, params = {}) => send(method, params, sessionId);
  const evaluate = async expression => {
    const value = await tab('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
    return value.result?.value;
  };
  const wait = (expression, timeout = 15000) => evaluate(`new Promise((resolve,reject) => { const check=()=>{if(${expression}){observer.disconnect();clearTimeout(timer);resolve(true)}}; const observer=new MutationObserver(check); const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Timed out waiting for DOM: '+${JSON.stringify(expression)}))},${timeout}); observer.observe(document,{subtree:true,childList:true,attributes:true});check(); })`);
  await tab('Runtime.enable'); await tab('Network.enable'); await tab('Page.enable');
  await tab('Network.setBlockedURLs', { urls: ['*://cdn.jsdelivr.net/*', '*://fonts.googleapis.com/*', '*://fonts.gstatic.com/*'] });
  await tab('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await tab('Page.navigate', { url: base });
  await wait(`document.getElementById('loginView')&&!document.getElementById('loginView').classList.contains('hidden')`);
  check(await evaluate(`(()=>{window.__inlineCspProbe=false;const script=document.createElement('script');script.textContent='window.__inlineCspProbe=true';document.body.append(script);script.remove();return window.__inlineCspProbe===false})()`), 'The browser Content Security Policy blocks injected inline scripts');
  await wait(`document.querySelector('.login-panel.is-entering')`);
  check(await evaluate(`getComputedStyle(document.querySelector('.login-panel')).animationName === 'softReveal' && getComputedStyle(document.querySelector('.login-submit')).animationName === 'softReveal' && getComputedStyle(document.querySelector('.login-logo')).animationName.includes('loginMarkIn')`), 'Login panel, wordmark and form controls animate on each login view');
  check(await evaluate(`getComputedStyle(document.querySelector('.login-wave--one')).animationName === 'loginWaveDrift' && Number(getComputedStyle(document.querySelector('.login-wave--one')).opacity)<=.12 && getComputedStyle(document.querySelector('.login-ambient')).pointerEvents === 'none'`), 'Login keeps a faint, non-interactive background away from the form');
  await evaluate(`new Promise(resolve=>setTimeout(resolve,850))`);
  check(await evaluate(`(()=>{const p=document.querySelector('.login-panel').getBoundingClientRect(),logo=document.querySelector('.login-logo').getBoundingClientRect(),inputs=[...document.querySelectorAll('#loginForm input')];return p.right<innerWidth/2&&Math.abs(logo.left-p.left)<1&&inputs.every(input=>{const s=getComputedStyle(input);return Math.abs(input.getBoundingClientRect().left-p.left)<1&&s.borderTopWidth==='0px'&&s.borderLeftWidth==='0px'&&s.borderRightWidth==='0px'&&s.borderBottomWidth==='1px'&&s.backgroundColor==='rgba(0, 0, 0, 0)'})})()`), 'Login logo and underlined transparent inputs align on the left side of the page');
  await evaluate(`const input=document.getElementById('loginCaptcha');input.value='abcde';input.dispatchEvent(new Event('input'))`);
  check(await evaluate(`document.getElementById('loginCaptcha').value==='ABCDE'&&getComputedStyle(document.getElementById('loginCaptcha')).textTransform==='uppercase'`), 'Captcha input uppercases typed letters automatically');
  check(await evaluate(`document.querySelector('.login-version')?.textContent.trim()==='v1.2.1'`), 'Login shows the REVA version');
  await evaluate(`document.getElementById('loginCaptcha').value=''`);
  const loginShot = await tab('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(output, 'reva-login.png'), Buffer.from(loginShot.data, 'base64'));
  await tab('Network.setCookie', { name: 'reva_session', value: token, url: base });
  await tab('Network.setCookie', { name: 'reva_csrf', value: 'browser-test-csrf', url: base });
  const failedListScript = await tab('Page.addScriptToEvaluateOnNewDocument', { source: `const savedFetch=window.fetch;window.fetch=function(url,...args){if(url==='/api/sessions'){window.fetch=savedFetch;return Promise.resolve(new Response(JSON.stringify({error:'List unavailable'}),{status:503,headers:{'Content-Type':'application/json'}}))}return savedFetch.call(this,url,...args)};` });
  await tab('Page.navigate', { url: base });
  await wait(`document.getElementById('sessionLoadError')&&!document.getElementById('sessionLoadError').classList.contains('hidden')`);
  await tab('Page.removeScriptToEvaluateOnNewDocument', { identifier: failedListScript.identifier });
  check(await evaluate(`document.getElementById('sessionLoadError').textContent.includes('Could not load saved analyses')&&!document.getElementById('sessionRetryBtn').disabled&&!document.getElementById('sessionList').textContent.includes('No saved analyses yet')`), 'An initial session-list failure offers retry instead of an empty-state claim');
  await evaluate(`document.getElementById('sessionRetryBtn').focus();document.getElementById('sessionRetryBtn').click()`);
  await wait(`document.querySelector('.session-row[data-id="${id}"]')`);
  await wait(`document.getElementById('sessionLoadError').classList.contains('hidden')`);
  check(true, 'Retry recovers the saved session list and clears the load error');
  check(await evaluate(`document.activeElement===document.getElementById('sessionSearch')`), 'Successful retry moves keyboard focus to session search before hiding the retry control');
  check(await evaluate(`document.getElementById('sessionSearch').getAttribute('aria-label')==='Search saved analyses'&&[...document.querySelectorAll('.session-row button')].every(button=>button.getAttribute('aria-label')?.includes('Renamed fixture'))`), 'Session search and every session action have descriptive accessible names');
  await evaluate(`window.sessionTestFetch=window.fetch;window.fetch=(url,...args)=>url==='/api/sessions'?Promise.resolve(new Response(JSON.stringify({error:'List unavailable'}),{status:503})):window.sessionTestFetch(url,...args);document.getElementById('sessionRetryBtn').click()`);
  await wait(`!document.getElementById('sessionLoadError').classList.contains('hidden')`);
  check(await evaluate(`!!document.querySelector('.session-row[data-id="${id}"]')&&document.getElementById('sessionLoadError').textContent.includes('last loaded list')&&!document.getElementById('sessionRetryBtn').disabled`), 'A refresh failure preserves the last loaded list and keeps retry available');
  await evaluate(`const search=document.getElementById('sessionSearch');search.value='no-such-analysis';search.dispatchEvent(new Event('input'))`);
  check(await evaluate(`document.getElementById('sessionList').textContent.includes('No analyses match your search.')`), 'An unmatched search has its own empty state');
  await evaluate(`document.getElementById('sessionSearch').value='';document.getElementById('sessionSearch').dispatchEvent(new Event('input'))`);
  check(await evaluate(`!!document.querySelector('.session-row[data-id="${id}"]')`), 'The retained session state remains searchable after a failed refresh');
  await evaluate(`window.fetch=window.sessionTestFetch;document.getElementById('sessionRetryBtn').click()`);
  await wait(`document.getElementById('sessionLoadError').classList.contains('hidden')`);
  await evaluate(`window.fetch=(url,...args)=>url==='/api/sessions/${id}'?Promise.resolve(new Response(JSON.stringify({error:'Export unavailable'}),{status:503})):window.sessionTestFetch(url,...args);document.querySelector('.session-export[data-id="${id}"]').click()`);
  await wait(`document.getElementById('toast').textContent.includes('Could not export chat: Export unavailable')`);
  check(await evaluate(`!document.getElementById('toast').classList.contains('hidden')&&!document.querySelector('.session-export[data-id="${id}"]').disabled`), 'Export failures display a useful message and allow another attempt');
  await evaluate(`window.fetch=window.sessionTestFetch;window.exportProbe={};window.exportCreateURL=URL.createObjectURL;window.exportRevokeURL=URL.revokeObjectURL;window.exportAnchorClick=HTMLAnchorElement.prototype.click;URL.createObjectURL=blob=>{window.exportProbe.blob=blob;return window.exportCreateURL(blob)};URL.revokeObjectURL=url=>{window.exportProbe.revoked=url;window.exportRevokeURL(url)};HTMLAnchorElement.prototype.click=function(){window.exportProbe.href=this.href;window.exportProbe.name=this.download;window.exportProbe.attached=this.isConnected};document.querySelector('.session-export[data-id="${id}"]').click()`);
  await wait(`!!window.exportProbe.href`);
  check(await evaluate(`(async()=>window.exportProbe.name==='Renamed fixture.md'&&window.exportProbe.attached&&!window.exportProbe.revoked&&!document.querySelector('a[download="Renamed fixture.md"]')&&(await window.exportProbe.blob.text()).includes('Session: ${id}'))()`), 'Export creates the expected Markdown download and keeps its URL alive while starting it');
  check(await evaluate(`new Promise(resolve=>setTimeout(()=>resolve(window.exportProbe.revoked===window.exportProbe.href),1200))`), 'Export releases its object URL after the download has started');
  await evaluate(`URL.createObjectURL=window.exportCreateURL;URL.revokeObjectURL=window.exportRevokeURL;HTMLAnchorElement.prototype.click=window.exportAnchorClick`);
  check(await evaluate(`getComputedStyle(document.getElementById('appHeader')).animationName === 'headerReveal' && getComputedStyle(document.getElementById('sessionSidebar')).animationName === 'sidebarReveal'`), 'App header and session sidebar animate on entry');
  await evaluate(`document.querySelector('.session-row[data-id="${id}"] .session-open').focus()`);
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await wait(`!document.getElementById('workbenchView').classList.contains('hidden')`);
  await wait(`document.querySelector('.session-row[data-id="${id}"] .session-open[aria-current="true"]')`);
  check(await evaluate(`document.querySelector('.session-row[data-id="${id}"] .session-open').getAttribute('aria-current')==='true'`), 'Space opens a saved analysis through its native button and exposes the current selection');
  check(await evaluate(`document.activeElement===document.querySelector('.session-row[data-id="${id}"] .session-open')`), 'Refreshing the selected session row preserves keyboard focus');
  check(await evaluate(`(() => {const sidebar=document.getElementById('fileSidebar');return [...sidebar.children].map(node=>node.id||node.className).join('|')==='findings-panel|goalsPanel|filePanel'&&!document.getElementById('goalsPanel').open})()`), 'The compact Goals menu sits directly under Export and above Files');
  await evaluate(`document.querySelector('#goalsPanel > summary').focus()`);
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  check(await evaluate(`document.getElementById('goalsPanel').open&&document.getElementById('runGoalsBtn').disabled`), 'Keyboard users can open Goals and Run stays disabled for an empty checklist');
  await evaluate(`document.getElementById('goalInput').value='Inspect the main function';document.getElementById('goalForm').requestSubmit()`);
  await wait(`document.querySelectorAll('.goal-row').length===1&&!document.getElementById('goalInput').disabled`);
  check(await evaluate(`document.getElementById('goalCount').textContent==='0/1'&&!document.getElementById('runGoalsBtn').disabled&&document.getElementById('goalInput').value===''`), 'Adding a goal persists it and makes the checklist ready to run');
  await evaluate(`document.querySelector('.goal-edit').click()`);
  await wait(`document.querySelector('.goal-editor textarea')===document.activeElement`);
  await evaluate(`document.querySelector('.goal-editor textarea').value='Inspect main and helper'`);
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await wait(`document.querySelector('.goal-label')?.textContent==='Inspect main and helper'&&!document.querySelector('.goal-editor')`);
  check(sessions.get(id).goals[0].text==='Inspect main and helper', 'Enter saves an edited goal to the conversation');
  await evaluate(`document.getElementById('goalInput').value='Temporary goal';document.getElementById('goalForm').requestSubmit()`);
  await wait(`document.querySelectorAll('.goal-row').length===2&&!document.getElementById('goalInput').disabled`);
  await evaluate(`document.querySelectorAll('.goal-label input')[1].click()`);
  check(await evaluate(`document.getElementById('goalCount').textContent==='0/2'&&[...document.querySelectorAll('.goal-label input')].every(input=>input.disabled&&!input.checked)`), 'Goal checkboxes show agent progress and cannot be checked by users');
  check(sessions.get(id).goals.every(goal=>!goal.done), 'Clicking a goal status cannot mark a task finished');
  await evaluate(`document.querySelectorAll('.goal-remove')[1].click()`);
  await wait(`document.querySelectorAll('.goal-row').length===1&&!document.getElementById('goalInput').disabled`);
  check(sessions.get(id).goals.length===1, 'Removing one goal preserves the other checklist items');
  const goalsViewport = await evaluate(`({width:innerWidth,height:innerHeight,light:document.documentElement.classList.contains('light'),collapsed:document.getElementById('sessionSidebar').classList.contains('is-collapsed')})`);
  await evaluate(`if(!document.getElementById('sessionSidebar').classList.contains('is-collapsed'))document.getElementById('sidebarCollapseBtn').click()`);
  for (const theme of ['dark', 'light']) {
    for (const [width, height] of [[1440,1000],[390,1000],[375,480]]) {
      await tab('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await evaluate(`document.documentElement.classList.toggle('light',${theme === 'light'});document.documentElement.classList.toggle('dark',${theme === 'dark'});document.getElementById('goalsPanel').scrollIntoView({block:'nearest'})`);
      await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
      const goalsMetric = await evaluate(`(() => {const panel=document.getElementById('goalsPanel'),r=panel.getBoundingClientRect(),input=document.getElementById('goalInput'),field=input.getBoundingClientRect();const overflow=document.documentElement.scrollWidth-innerWidth;return{ok:panel.open&&r.left>=0&&r.right<=innerWidth&&field.width>60&&field.right<=r.right&&overflow<=2&&getComputedStyle(panel).animationName==='none',open:panel.open,left:r.left,right:r.right,innerWidth,overflow,fieldWidth:field.width,fieldRight:field.right,animation:getComputedStyle(panel).animationName}})()`);
      check(goalsMetric.ok, `The open Goals menu fits without horizontal overflow or animation in ${theme} mode at ${width}×${height} (${JSON.stringify(goalsMetric)})`);
      if (theme==='dark'&&width!==375) {
        const shot=await tab('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(output,`reva-goals-${width}.png`),Buffer.from(shot.data,'base64'));
      }
    }
  }
  await tab('Emulation.setDeviceMetricsOverride', { width:goalsViewport.width,height:goalsViewport.height,deviceScaleFactor:1,mobile:false });
  await evaluate(`document.documentElement.classList.toggle('light',${goalsViewport.light});document.documentElement.classList.toggle('dark',${!goalsViewport.light});if(${!goalsViewport.collapsed})document.getElementById('sidebarCollapseBtn').click()`);
  await evaluate(`document.getElementById('chatSkillsBtn').click()`);
  await wait(`!document.getElementById('skillsMenu').classList.contains('hidden') && document.querySelectorAll('#skillsList .skill-option').length >= 5`);
  const skillPicker = await evaluate(`(() => ({ options: [...document.querySelectorAll('#skillsList .skill-option')].map(option => option.querySelector('.skill-option-name').textContent), emptyHidden: document.getElementById('skillsEmpty').classList.contains('hidden'), expanded: document.getElementById('chatSkillsBtn').getAttribute('aria-expanded') }))()`);
  check(skillPicker.options.includes('RE-Triage') && skillPicker.options.includes('Patch-Diff') && skillPicker.emptyHidden && skillPicker.expanded === 'true', 'The composer skills button opens a searchable list of admin-activated skills');
  const skillPoint = await evaluate(`(()=>{const rect=document.querySelector('#skillsList .skill-option').getBoundingClientRect();return{x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`);
  await tab('Input.dispatchMouseEvent', { type: 'mouseMoved', x: skillPoint.x, y: skillPoint.y });
  await wait(`!document.getElementById('skillTooltip').classList.contains('hidden')`);
  const hoveredSkill = await evaluate(`(()=>{const option=document.querySelector('#skillsList .skill-option');const tooltip=document.getElementById('skillTooltip');return{name:option.querySelector('.skill-option-name').textContent,description:option.querySelector('.sr-only').textContent.replace(/^:\\s*/,''),text:tooltip.textContent,describedBy:option.getAttribute('aria-describedby')}})()`);
  check(hoveredSkill.text === hoveredSkill.description && hoveredSkill.describedBy === 'skillTooltip' && !hoveredSkill.name.includes(' '), `Hovering a skill shows its description beside the short hyphenated name (${JSON.stringify(hoveredSkill)})`);
  await tab('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await wait(`document.getElementById('skillTooltip').classList.contains('hidden')`);
  check(await evaluate(`document.querySelector('#skillsList .skill-option').getAttribute('aria-describedby') === null`), 'Leaving a skill hides its description tooltip');
  await tab('Input.dispatchMouseEvent', { type: 'mousePressed', x: skillPoint.x, y: skillPoint.y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen' });
  await evaluate(`new Promise(resolve=>setTimeout(resolve,520))`);
  await wait(`!document.getElementById('skillTooltip').classList.contains('hidden')`);
  const longPressedSkill = await evaluate(`(()=>{const option=document.querySelector('#skillsList .skill-option');const tooltip=document.getElementById('skillTooltip');return{text:tooltip.textContent,description:option.querySelector('.sr-only').textContent.replace(/^:\\s*/,''),pressed:option.getAttribute('aria-pressed')}})()`);
  await tab('Input.dispatchMouseEvent', { type: 'mouseReleased', x: skillPoint.x, y: skillPoint.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'pen' });
  await wait(`document.getElementById('skillTooltip').classList.contains('hidden')`);
  check(longPressedSkill.text === longPressedSkill.description && longPressedSkill.pressed === 'false', `Pressing and holding a skill with a stylus shows its description without selecting it (${JSON.stringify(longPressedSkill)})`);
  await wait(`(() => {const menu=document.getElementById('skillsMenu');return menu.getAnimations().every(animation=>animation.playState==='finished')})()`);
  const skillMenuGeometry = await evaluate(`(()=>{const menu=document.getElementById('skillsMenu'),button=document.getElementById('chatSkillsBtn'),s=getComputedStyle(menu),b=button.getBoundingClientRect(),m=menu.getBoundingClientRect();return{animationName:s.animationName,position:s.position,zIndex:Number(s.zIndex),menuBottom:m.bottom,buttonTop:b.top,menuTop:m.top,buttonLeft:b.left,menuLeft:m.left,menuRight:m.right,innerWidth}})()`);
  check(skillMenuGeometry.animationName==='skillsMenuIn'&&skillMenuGeometry.position==='fixed'&&skillMenuGeometry.zIndex>=1000&&skillMenuGeometry.menuBottom<=skillMenuGeometry.buttonTop+1&&skillMenuGeometry.menuTop>=0&&Math.abs(skillMenuGeometry.menuLeft-skillMenuGeometry.buttonLeft)<=12&&skillMenuGeometry.menuRight<=skillMenuGeometry.innerWidth&&skillMenuGeometry.menuLeft>=0, `The skills box animates open above and to the left of the button, fixed above other UI (${JSON.stringify(skillMenuGeometry)})`);
  check(await evaluate(`(()=>{const s=getComputedStyle(document.getElementById('skillsList'));return s.overflowY==='auto'&&(s.scrollbarWidth==='thin'||s.scrollbarColor!=='auto')})()`), 'The skills list uses the app scrollbar styling');
  await evaluate(`document.getElementById('skillsSearch').value='patch-diff';document.getElementById('skillsSearch').dispatchEvent(new Event('input'))`);
  await wait(`document.querySelectorAll('#skillsList .skill-option').length === 1 && document.querySelector('#skillsList .skill-option').textContent.includes('Patch-Diff')`);
  check(true, 'Searching the skills list narrows it to matching skills');
  await evaluate(`document.getElementById('skillsSearch').value='no such skill';document.getElementById('skillsSearch').dispatchEvent(new Event('input'))`);
  await wait(`document.querySelectorAll('#skillsList .skill-option').length === 0 && document.getElementById('skillsEmpty').textContent.includes('No skills match')`);
  check(true, 'An unmatched skills search shows a clear empty state');
  await evaluate(`document.getElementById('skillsSearch').value='';document.getElementById('skillsSearch').dispatchEvent(new Event('input'));document.querySelector('#skillsList .skill-option').click()`);
  check(await evaluate(`document.getElementById('chatSkillsCount').textContent === '1' && !document.getElementById('chatSkillsCount').hidden && document.querySelector('#skillsList .skill-option').getAttribute('aria-pressed') === 'true'`), 'Selecting a skill updates its check state and the composer badge');
  await evaluate(`document.getElementById('skillsMenuSelectAll').click()`);
  const selectAllDebug = await evaluate(`(()=>{const options=[...document.querySelectorAll('#skillsList .skill-option')];return{len:options.length,count:document.getElementById('chatSkillsCount').textContent,pressed:options.map(option=>option.getAttribute('aria-pressed')),disabled:document.getElementById('skillsMenuSelectAll').disabled,activeIsFirst:document.activeElement===options[0],activeTag:document.activeElement?.tagName,activeId:document.activeElement?.id,activeClass:document.activeElement?.className}})()`);
  check(selectAllDebug.len>=5&&selectAllDebug.count===String(selectAllDebug.len)&&selectAllDebug.pressed.every(value=>value==='true')&&selectAllDebug.disabled&&selectAllDebug.activeIsFirst, `Select all chooses every visible skill and moves focus to keep keyboard use flowing (${JSON.stringify(selectAllDebug)})`);
  await evaluate(`document.getElementById('skillsMenuClear').click()`);
  check(await evaluate(`document.getElementById('chatSkillsCount').hidden && ![...document.querySelectorAll('#skillsList .skill-option')].some(option => option.getAttribute('aria-pressed') === 'true') && !document.getElementById('skillsMenuSelectAll').disabled`), 'Clear removes every selected skill from the request');
  await evaluate(`document.getElementById('skillsSearch').focus()`);
  const skillsKey = async (key, code, vk) => {
    await tab('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk });
    await tab('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  };
  await skillsKey('Home', 'Home', 36);
  check(await evaluate(`document.activeElement === document.getElementById('skillsSearch')`), 'Home and End stay in the skills search input so caret movement is not hijacked');
  await skillsKey('ArrowDown', 'ArrowDown', 40);
  check(await evaluate(`document.activeElement === document.querySelector('#skillsList .skill-option')`), 'ArrowDown moves focus from the skills search into the first option');
  await skillsKey('End', 'End', 35);
  check(await evaluate(`document.activeElement === [...document.querySelectorAll('#skillsList .skill-option')].at(-1)`), 'End jumps focus to the last skill option');
  await skillsKey('ArrowUp', 'ArrowUp', 38);
  check(await evaluate(`document.activeElement === [...document.querySelectorAll('#skillsList .skill-option')].at(-2)`), 'ArrowUp moves focus to the previous skill option');
  await skillsKey('Home', 'Home', 36);
  await evaluate(`document.querySelector('#skillsList .skill-option').click()`);
  check(await evaluate(`document.activeElement === document.querySelector('#skillsList .skill-option') && document.activeElement.getAttribute('aria-pressed') === 'true' && document.getElementById('chatSkillsCount').textContent === '1'`), 'Toggling a skill from the keyboard keeps focus on its re-rendered option');
  await evaluate(`document.getElementById('skillsMenuClear').click();document.getElementById('skillsSearch').focus()`);
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait(`document.getElementById('skillsMenu').classList.contains('hidden')`);
  check(await evaluate(`document.getElementById('chatSkillsBtn').getAttribute('aria-expanded') === 'false'`), 'Escape closes the skills picker and restores its button state');
  await evaluate(`window.__goalFetch=window.fetch;window.fetch=async(url,init)=>{if(String(url).endsWith('/ask/async')){window.__goalRunPayload=JSON.parse(init.body);return new Response(JSON.stringify({error:'Goal run fixture unavailable'}),{status:503})}return window.__goalFetch(url,init)};document.getElementById('runGoalsBtn').click()`);
  await wait(`document.getElementById('toast').textContent==='Goal run fixture unavailable'&&!document.querySelector('.pending-log')`);
  check(await evaluate(`window.__goalRunPayload.question.includes('all unfinished goals')&&!document.getElementById('runGoalsBtn').disabled`), 'Run goals starts the normal analysis flow and recovers cleanly if the job cannot start');
  await evaluate(`document.getElementById('chatInput').value='Keep this question';document.getElementById('chatInput').dispatchEvent(new Event('input'));document.querySelector('#quickPrompts [data-q]').click()`);
  await wait(`window.__goalRunPayload.question.startsWith('Summarize')&&!document.querySelector('.pending-log')`);
  check(await evaluate(`document.getElementById('chatInput').value==='Keep this question'`), 'A quick prompt preserves the question being drafted');
  await evaluate(`window.fetch=window.__goalFetch;document.getElementById('chatInput').value='';document.getElementById('chatInput').dispatchEvent(new Event('input'));document.getElementById('goalsPanel').open=false`);
  await wait(`document.getElementById('chatSendBtn').hidden`);
  check(await evaluate(`(() => {const form=document.getElementById('chatForm'),input=document.getElementById('chatInput'),send=document.getElementById('chatSendBtn'),attach=document.getElementById('chatAttachBtn'),f=form.getBoundingClientRect(),a=attach.getBoundingClientRect();return input.placeholder==='Ask REVA'&&input.getAttribute('aria-label')==='Ask REVA'&&getComputedStyle(form).borderRadius==='28px'&&send.hidden&&getComputedStyle(send).display==='none'&&attach.type==='button'&&a.x>=f.x&&a.right<f.right})()`), 'The empty composer is one rounded capsule with a left upload control, Ask REVA placeholder and no visible Send button');
  await evaluate(`document.getElementById('chatInput').value='   ';document.getElementById('chatInput').dispatchEvent(new Event('input'))`);
  check(await evaluate(`document.getElementById('chatSendBtn').hidden`), 'Whitespace alone keeps the Send button hidden');
  check(await evaluate(`document.getElementById('chatModelBtn').hidden&&document.getElementById('chatActionSlot').inert`), 'An empty or whitespace-only draft keeps the model selector hidden and outside keyboard navigation');
  const sendMotion = await evaluate(`(async()=>{const input=document.getElementById('chatInput'),slot=document.getElementById('chatActionSlot'),button=document.getElementById('chatSendBtn'),frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))),sample=()=>{const animations=slot.getAnimations();animations.forEach(animation=>{animation.pause();animation.currentTime=animation.effect.getTiming().duration/2});const result={opacity:Number(getComputedStyle(slot).opacity),width:slot.getBoundingClientRect().width,active:animations.length};animations.forEach(animation=>animation.play());return result},settle=()=>Promise.allSettled(slot.getAnimations().map(animation=>animation.finished));const initialHeight=document.getElementById('chatForm').offsetHeight;input.value='Animate Send';input.dispatchEvent(new Event('input'));await frame();const incoming=sample();await settle();const shown={opacity:Number(getComputedStyle(slot).opacity),width:slot.offsetWidth,hidden:button.hidden,inert:slot.inert};button.focus();input.value='';input.dispatchEvent(new Event('input'));const dismiss={inert:slot.inert,hidden:button.hidden,focusRestored:document.activeElement===input};await frame();const outgoing=sample();await settle();await new Promise(resolve=>setTimeout(resolve,240));return{incoming,shown,dismiss,outgoing,finished:{hidden:button.hidden,width:slot.offsetWidth,opacity:Number(getComputedStyle(slot).opacity)},heightStable:initialHeight===document.getElementById('chatForm').offsetHeight}})()`);
  check(sendMotion.incoming.active>0&&sendMotion.incoming.opacity>0&&sendMotion.incoming.opacity<1&&sendMotion.incoming.width>0&&sendMotion.incoming.width<182&&sendMotion.shown.opacity===1&&sendMotion.shown.width===182&&!sendMotion.shown.hidden&&!sendMotion.shown.inert, `Send and the model selector fade and expand into the composer (${JSON.stringify(sendMotion.incoming)})`);
  check(sendMotion.dismiss.inert&&!sendMotion.dismiss.hidden&&sendMotion.dismiss.focusRestored&&sendMotion.outgoing.active>0&&sendMotion.outgoing.opacity>0&&sendMotion.outgoing.opacity<1&&sendMotion.finished.hidden&&sendMotion.finished.width===0&&sendMotion.finished.opacity===0&&sendMotion.heightStable, `Send animates out before hiding, restores focus and leaves no empty space (${JSON.stringify(sendMotion.outgoing)})`);
  check(await evaluate(`(async()=>{const input=document.getElementById('chatInput'),slot=document.getElementById('chatActionSlot'),set=value=>{input.value=value;input.dispatchEvent(new Event('input'))},frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));set('First draft');await frame();set('');await frame();set('Keep typing');await new Promise(resolve=>setTimeout(resolve,300));return !document.getElementById('chatSendBtn').hidden&&!slot.inert&&slot.dataset.visible==='true'&&Number(getComputedStyle(slot).opacity)===1})()`), 'Typing again during the exit animation cancels the old hide and keeps Send usable');
  check(await evaluate(`(()=>{const model=document.getElementById('chatModelBtn');return !model.hidden&&!model.disabled&&model.type==='button'&&model.getAttribute('aria-haspopup')==='dialog'&&document.getElementById('chatModelLabel').textContent===document.getElementById('modelPill').textContent})()`), 'The revealed model control names the current model and opens a dialog without submitting chat');
  await evaluate(`document.getElementById('chatInput').focus()`);
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  check(await evaluate(`document.activeElement===document.getElementById('chatModelBtn')`), 'Tab from the draft reaches the model selector before Send');
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await wait(`document.getElementById('modelModal').open`);
  check(await evaluate(`document.getElementById('chatInput').value==='Keep typing'&&!document.querySelector('.pending-log')`), 'Keyboard activation opens the existing model picker and preserves the unsent draft');
  await evaluate(`document.getElementById('modelModalClose').click()`);
  check(await evaluate(`document.activeElement===document.getElementById('chatModelBtn')`), 'Closing the picker returns focus to the composer model control');
  await evaluate(`document.getElementById('chatInput').value='';document.getElementById('chatInput').dispatchEvent(new Event('input'))`);
  await wait(`document.getElementById('chatSendBtn').hidden`);
  check(await evaluate(`document.getElementById('chatModelBtn').hidden&&document.activeElement===document.getElementById('chatInput')`), 'Clearing the draft hides both actions and restores focus from the model selector');
  await evaluate(`Promise.race([Promise.allSettled(document.getAnimations().filter(animation=>animation.effect.getTiming().iterations!==Infinity).map(animation=>animation.finished)),new Promise(resolve=>setTimeout(resolve,500))])`);
  const attachPoint = await evaluate(`(()=>{const rect=document.getElementById('chatAttachBtn').getBoundingClientRect();return{x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`);
  await tab('Input.dispatchMouseEvent', { type: 'mouseMoved', x: attachPoint.x, y: attachPoint.y });
  await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))).then(()=>Promise.allSettled(document.getElementById('chatAttachBtn').getAnimations({subtree:true}).map(animation=>animation.finished)))`);
  const attachHover = await evaluate(`({hovered:document.getElementById('chatAttachBtn').matches(':hover'),hoverMedia:matchMedia('(hover: hover)').matches,finePointer:matchMedia('(pointer: fine)').matches,iconTransform:getComputedStyle(document.querySelector('#chatAttachBtn svg')).transform,buttonTransform:getComputedStyle(document.getElementById('chatAttachBtn')).transform})`);
  check(attachHover.hovered&&attachHover.iconTransform!=='none'&&attachHover.buttonTransform!=='none', `Hovering the upload control lifts it and smoothly rotates its plus icon (${JSON.stringify(attachHover)})`);
  await tab('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await evaluate(`document.getElementById('chatInput').value=${JSON.stringify('First line\nSecond line\nThird line')};document.getElementById('chatInput').dispatchEvent(new Event('input'))`);
  check(await evaluate(`document.getElementById('chatInput').getBoundingClientRect().height>60&&!document.getElementById('chatSendBtn').hidden`), 'The composer grows for multiple lines and reveals Send for a nonempty draft');
  for (const theme of ['dark', 'light']) {
    const scrollbar = await evaluate(`(() => {
      const root=document.documentElement,previous=root.className,input=document.getElementById('chatInput'),chat=document.getElementById('chatMessages'),draft=input.value;
      try {
        root.classList.remove('dark','light');root.classList.add(${JSON.stringify(theme)});
        input.value=Array.from({length:30},(_,i)=>'Draft line '+i).join('\\n');input.dispatchEvent(new Event('input'));
        const style=getComputedStyle(input),chatStyle=getComputedStyle(chat),thumb=getComputedStyle(input,'::-webkit-scrollbar-thumb'),chatThumb=getComputedStyle(chat,'::-webkit-scrollbar-thumb');
        input.scrollTop=input.scrollHeight;
        return {scrolls:input.scrollHeight>input.clientHeight&&input.scrollTop>0&&input.getBoundingClientRect().height<=160,
          matches:style.scrollbarWidth==='thin'&&style.scrollbarWidth===chatStyle.scrollbarWidth&&style.scrollbarColor===chatStyle.scrollbarColor&&style.scrollbarGutter===chatStyle.scrollbarGutter&&thumb.backgroundColor===chatThumb.backgroundColor&&thumb.borderRadius==='999px'&&getComputedStyle(input,'::-webkit-scrollbar-track').backgroundColor==='rgba(0, 0, 0, 0)'};
      } finally {root.className=previous;input.value=draft;input.dispatchEvent(new Event('input'));}
    })()`);
    check(scrollbar.scrolls, `Long composer drafts stay height-limited and scroll in ${theme} mode`);
    check(scrollbar.matches, `The composer scrollbar matches the chat's slim rounded transparent-track scrollbar in ${theme} mode`);
  }
  await evaluate(`window.__composerFetch=window.fetch;window.fetch=(url,...args)=>String(url).endsWith('/ask/async')?Promise.resolve(new Response(JSON.stringify({error:'Start unavailable'}),{status:503})):window.__composerFetch(url,...args);document.getElementById('chatInput').value='Retry this question';document.getElementById('chatInput').dispatchEvent(new Event('input'));document.getElementById('chatSendBtn').click()`);
  await wait(`document.getElementById('toast').textContent==='Start unavailable'&&!document.querySelector('.pending-log')`);
  check(await evaluate(`document.getElementById('chatInput').value==='Retry this question'&&!document.getElementById('chatSendBtn').hidden&&![...document.querySelectorAll('#chatMessages .msg-body')].some(node=>node.textContent==='Retry this question')`), 'A rejected start restores the draft and removes its temporary message and thinking indicator');
  await evaluate(`window.fetch=window.__composerFetch;document.getElementById('chatInput').value='Explain main';document.getElementById('chatInput').dispatchEvent(new Event('input'))`);
  const sendAction = await evaluate(`(() => {const b=document.getElementById('chatSendBtn'),s=getComputedStyle(b);return{width:parseFloat(s.width),height:parseFloat(s.height),radius:s.borderRadius,label:b.getAttribute('aria-label'),mode:b.dataset.mode,sendVisible:!b.hidden&&getComputedStyle(b.querySelector('.chat-send-icon')).display!=='none',stopVisible:getComputedStyle(b.querySelector('.chat-stop-icon')).display!=='none',text:b.textContent.trim()}})()`);
  check(sendAction.width===44&&sendAction.height===44&&sendAction.radius==='50%'&&sendAction.mode==='send'&&sendAction.label==='Send message'&&sendAction.sendVisible&&!sendAction.stopVisible&&sendAction.text==='', `Composer uses a 44px circular arrow with an accessible send label (${JSON.stringify(sendAction)})`);
  await evaluate(`document.getElementById('chatSendBtn').click()`);
  check(await evaluate(`document.getElementById('chatModelBtn').disabled&&!document.getElementById('chatModelBtn').hidden`), 'While analysis runs the model selector is disabled and Stop remains available');
  check(await evaluate(`document.getElementById('runGoalsBtn').disabled&&document.getElementById('goalInput').disabled&&document.querySelector('.goal-edit').disabled`), 'Checklist changes are paused while REVA is working on the saved goals');
  check(await evaluate(`(() => {const pending=document.querySelector('.pending-log'),s=getComputedStyle(pending),dot=pending.querySelector('.activity-header-icon .thinking-dot'),spans=dot?.querySelectorAll('span')||[],logs=pending.querySelector('.activity-logs'),toggle=pending.querySelector('.activity-summary'),label=pending.querySelector('.activity-row-label'),labelStyle=getComputedStyle(label);return !!pending&&pending.classList.contains('activity-card')&&pending.dataset.state==='running'&&s.borderTopWidth==='1px'&&s.borderTopLeftRadius==='12px'&&s.backgroundColor!=='rgba(0, 0, 0, 0)'&&s.boxShadow==='none'&&s.maxWidth==='500px'&&s.animationName==='activityCardIn'&&spans.length===3&&dot.getAttribute('aria-hidden')==='true'&&!pending.querySelector('.activity-title,.activity-head')&&label.textContent==='AI thinking'&&labelStyle.fontSize==='13px'&&labelStyle.fontWeight==='700'&&pending.querySelector('[role="log"]').textContent.includes('Reviewing your request')&&logs.hidden&&toggle.getAttribute('aria-expanded')==='false'&&toggle.getAttribute('aria-controls')===logs.id&&logs.id.startsWith('activity-logs-')&&!pending.querySelector('.spinner')&&document.getElementById('chatSendBtn').dataset.mode==='stop'&&!document.getElementById('chatSendBtn').hidden})()`), 'Sending immediately shows a rounded activity card with a three-dot spinner, big bold process row and hidden logs while keeping Stop available');
  const thinkingViewport = await evaluate(`({width:innerWidth,height:innerHeight,light:document.documentElement.classList.contains('light'),sidebarCollapsed:document.getElementById('sessionSidebar').classList.contains('is-collapsed')})`);
  await evaluate(`if(!document.getElementById('sessionSidebar').classList.contains('is-collapsed'))document.getElementById('sidebarCollapseBtn').click()`);
  for (const theme of ['dark', 'light']) {
    for (const width of [1440, 390]) {
      await tab('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 600 });
      await evaluate(`document.documentElement.classList.toggle('light',${theme === 'light'});document.documentElement.classList.toggle('dark',${theme === 'dark'})`);
      await evaluate(`document.querySelector('.thinking-dot').scrollIntoView({block:'nearest'});Promise.race([Promise.allSettled(document.getAnimations().filter(animation=>animation.effect.getTiming().iterations!==Infinity).map(animation=>animation.finished)),new Promise(resolve=>setTimeout(resolve,500))])`);
      check(await evaluate(`(()=>{const card=document.querySelector('.activity-card'),dot=card.querySelector('.activity-header-icon .thinking-dot'),s=getComputedStyle(dot),c=getComputedStyle(card),spans=[...dot.querySelectorAll('span')],r=dot.getBoundingClientRect(),cr=card.getBoundingClientRect(),visible=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest('.activity-summary');const runningRow=card.querySelector('.activity-row--running'),nextRow=runningRow?.nextElementSibling;return c.borderRadius==='12px'&&c.borderTopWidth==='1px'&&c.boxShadow==='none'&&c.maxWidth==='500px'&&getComputedStyle(runningRow).animationName==='activityActivePulse'&&(!nextRow||getComputedStyle(nextRow).borderTopWidth==='0px')&&cr.left>=0&&cr.right<=innerWidth&&document.documentElement.scrollWidth<=innerWidth&&s.color===${theme === 'dark' ? "'rgb(244, 244, 245)'" : "'rgb(24, 24, 27)'"}&&spans.length===3&&spans.every(span=>{const ss=getComputedStyle(span);return ss.width==='3.5px'&&ss.height==='3.5px'&&ss.borderRadius==='50%'&&ss.animationName==='activityHeaderPulse'&&ss.animationIterationCount==='infinite'})&&dot.getAttribute('aria-hidden')==='true'&&!!visible})()`), `The rounded activity box fits and shows one pulsing header spinner in ${theme} mode at ${width}px`);
      check(await evaluate(`(()=>{const row=document.querySelector('.activity-row--running .activity-row-icon .thinking-dot');if(!row)return false;const spans=[...row.querySelectorAll('span')];const expected=${theme === 'dark' ? "'rgb(52, 211, 153)'" : "'rgb(5, 150, 105)'"};return getComputedStyle(row).color===expected&&spans.length===3&&spans.every(span=>getComputedStyle(span).animationName==='activityDot')})()`), `Sub-row spinners keep their green three-dot animation in ${theme} mode at ${width}px`);
      check(await evaluate(`(() => {const summary=document.querySelector('.activity-summary'),card=document.querySelector('.activity-card'),r=summary.getBoundingClientRect(),cr=card.getBoundingClientRect();return r.width===cr.width-2&&summary.querySelectorAll('.thinking-dot').length===1&&summary.querySelector('.activity-header-icon').getBoundingClientRect().width===18&&summary.querySelector('.activity-caret')&&summary.getAttribute('title')==='Show logs'})()`), `The activity header keeps the spinner, status and log affordance inside the box in ${theme} mode at ${width}px`);
      check(await evaluate(`(() => {const timer=document.querySelector('.pending-elapsed'),card=document.querySelector('.activity-card'),r=timer.getBoundingClientRect(),cr=card.getBoundingClientRect(),s=getComputedStyle(timer);return timer.getAttribute('role')==='timer'&&timer.getAttribute('aria-live')==='off'&&!timer.classList.contains('sr-only')&&/^\\d+(?:m \\d{2})?s$/.test(timer.textContent)&&s.fontSize==='10.5px'&&s.fontVariantNumeric==='tabular-nums'&&r.right<=cr.right&&r.left>=cr.left&&r.top>=cr.top&&r.bottom<=cr.bottom})()`), `Small elapsed timer stays inside the activity box in ${theme} mode at ${width}px`);
      await evaluate(`document.querySelector('.pending-log .activity-summary').click()`);
      check(await evaluate(`(()=>{const card=document.querySelector('.pending-log'),logs=card.querySelector('.activity-logs'),stack=card.querySelector('.activity-stack'),log=logs.querySelector('[role="log"]'),cr=card.getBoundingClientRect(),lr=logs.getBoundingClientRect();return !logs.hidden&&card.classList.contains('is-logs-open')&&getComputedStyle(logs).animationName==='activityLogsIn'&&lr.left>=cr.left-.5&&lr.right<=cr.right+.5&&cr.right<=innerWidth&&document.documentElement.scrollWidth<=innerWidth&&parseFloat(getComputedStyle(stack).maxHeight)===160&&parseFloat(getComputedStyle(log).maxHeight)<=176&&parseFloat(log.getBoundingClientRect().height)<=176})()`), `Opening logs keeps the activity card and its capped scroll areas inside ${theme} mode at ${width}px`);
      await evaluate(`document.querySelector('.pending-log .activity-summary').click()`);
      check(await evaluate(`document.querySelector('.pending-log .activity-logs').hidden&&document.querySelector('.pending-log .activity-summary').getAttribute('aria-expanded')==='false'`), `Closing activity logs works in ${theme} mode at ${width}px`);
      const screenshot = await tab('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(output, `reva-thinking-${theme}-${width}.png`), Buffer.from(screenshot.data, 'base64'));
    }
  }
  await tab('Emulation.setDeviceMetricsOverride', { width: thinkingViewport.width, height: thinkingViewport.height, deviceScaleFactor: 1, mobile: thinkingViewport.width < 600 });
  await evaluate(`document.documentElement.classList.toggle('light',${thinkingViewport.light});document.documentElement.classList.toggle('dark',${!thinkingViewport.light})`);
  await evaluate(`if(document.getElementById('sessionSidebar').classList.contains('is-collapsed')!==${thinkingViewport.sidebarCollapsed})document.getElementById('sidebarCollapseBtn').click()`);
  await tab('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  check(await evaluate(`(()=>{const card=document.querySelector('.activity-card'),row=card.querySelector('.activity-row'),caret=card.querySelector('.activity-caret'),dots=[...card.querySelectorAll('.thinking-dot > span')];return dots.length>=3&&dots.every(dot=>{const s=getComputedStyle(dot);return s.animationName==='none'&&s.opacity==='1'&&s.transform==='none'})&&getComputedStyle(card).animationName==='none'&&getComputedStyle(row).animationName==='none'&&getComputedStyle(caret).transitionDuration==='0s'})()`), 'The activity card, rows and three spinner dots stay static with reduced motion enabled');
  await tab('Emulation.setEmulatedMedia', { features: [] });
  const elapsedBefore = await evaluate(`document.querySelector('.pending-elapsed').textContent`);
  await wait(`document.querySelector('.pending-elapsed').textContent!==${JSON.stringify(elapsedBefore)}`);
  check(true, 'The elapsed processing timer advances while analysis runs');
  await waiting;
  await wait(`document.querySelector('.pending-log')?.querySelectorAll('.activity-row').length>=2&&document.querySelector('.pending-log .pending-events').textContent.includes('Checking main and helper before verifying the result.')`);
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log'),rows=[...card.querySelectorAll('.activity-row')].map(row=>({title:row.querySelector('.activity-row-label')?.textContent||'',detail:row.querySelector('.activity-row-detail')?.textContent||'',state:row.dataset.state})),labels=[...card.querySelectorAll('.activity-row-label')],dots=card.querySelectorAll('.activity-header-icon .thinking-dot > span');return !card.querySelector('.activity-title,.activity-head')&&rows.length>=2&&rows.some(row=>row.title==='AI thinking')&&rows.some(row=>row.title==='Using REA')&&rows.some(row=>row.state==='running')&&rows.some(row=>row.state==='done')&&rows.every(row=>row.detail==='')&&labels.length>=2&&labels.every(label=>{const style=getComputedStyle(label);return style.fontSize==='13px'&&style.fontWeight==='700'})&&card.querySelector('.activity-logs').hidden&&card.querySelector('.pending-events').textContent.includes('fixture_tool')&&!window.__activityXss&&!card.querySelector('.pending-events img')&&dots.length===3})()`), 'Live activity shows the current process and previous actions with matching big bold labels while logs stay hidden');
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log'),thinkingRows=[...card.querySelectorAll('.activity-row--thinking')];return thinkingRows.length>=2&&thinkingRows.every(row=>{const toggle=row.querySelector('.activity-thinking-toggle'),steps=row.querySelector('.activity-thinking-steps');return !!toggle&&toggle.getAttribute('aria-expanded')==='false'&&steps.hidden})})()`), 'Live thinking history stays compact while the current process runs');
  await evaluate(`document.querySelector('.pending-log .activity-thinking-toggle').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log'),toggle=card.querySelector('.activity-thinking-toggle'),row=card.querySelector('.activity-row--thinking'),steps=card.querySelector('.activity-thinking-steps'),caret=toggle.querySelector('.activity-row-caret');return !steps.hidden&&toggle.getAttribute('aria-expanded')==='true'&&row.classList.contains('is-open')&&getComputedStyle(caret).transform!=='none'&&getComputedStyle(steps).animationName==='activityStepsIn'&&card.querySelectorAll('.activity-row--thinking').length>=2&&card.querySelectorAll('.activity-thinking-steps:not([hidden])').length===1})()`), 'Expanding a live AI thinking row reveals its steps with a left-to-right reveal');
  await evaluate(`document.querySelector('.pending-log .activity-thinking-toggle').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log'),toggle=card.querySelector('.activity-thinking-toggle'),steps=card.querySelector('.activity-thinking-steps');return steps.hidden&&toggle.getAttribute('aria-expanded')==='false'&&!card.querySelector('.activity-row--thinking').classList.contains('is-open')})()`), 'Collapsing AI thinking hides the step list again');
  await evaluate(`document.querySelector('.activity-summary').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log'),logs=card.querySelector('.activity-logs'),toggle=card.querySelector('.activity-summary');return !logs.hidden&&toggle.getAttribute('aria-expanded')==='true'&&toggle.getAttribute('title')==='Hide logs'&&logs.querySelector('[role="log"]').textContent.includes('fixture_tool')&&card.classList.contains('is-logs-open')&&getComputedStyle(logs).animationName==='activityLogsIn'})()`), 'Clicking the activity box opens its detailed logs');
  await evaluate(`document.querySelector('.activity-summary').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log');return card.querySelector('.activity-logs').hidden&&card.querySelector('.activity-summary').getAttribute('aria-expanded')==='false'&&!card.classList.contains('is-logs-open')})()`), 'Clicking again hides the detailed logs while keeping the activity stack visible');
  await evaluate(`document.querySelector('.activity-summary').focus()`);
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log'),toggle=card.querySelector('.activity-summary');return !card.querySelector('.activity-logs').hidden&&toggle.getAttribute('aria-expanded')==='true'&&document.activeElement===toggle})()`), 'Keyboard users can open live activity logs with Space and retain focus');
  await evaluate(`Promise.race([Promise.allSettled(document.getAnimations().filter(animation=>animation.effect.getTiming().iterations!==Infinity).map(animation=>animation.finished)),new Promise(resolve=>setTimeout(resolve,500))])`);
  const thinkingShot = await tab('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(output, 'reva-thinking-desktop.png'), Buffer.from(thinkingShot.data, 'base64'));
  check(Boolean(sessions.get(id).activeJobId), 'Active job is saved before refresh');
  jobManager.get(sessions.get(id), sessions.get(id).activeJobId).createdAt = new Date(Date.now() - 65000).toISOString();
  await tab('Page.navigate', { url: base });
  await wait(`document.querySelector('#chatSendBtn[data-mode="stop"]')`);
  check(true, 'Refresh automatically restores the selected session and reconnects to its active job');
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log'),dots=[...card.querySelectorAll('.activity-header-icon .thinking-dot > span')];return card.dataset.state==='running'&&dots.length===3&&dots.every(dot=>getComputedStyle(dot).animationName==='activityHeaderPulse')})()`), 'Reconnecting to an active job restores the pulsing header spinner in the activity box');
  check(await evaluate(`(() => {const card=document.querySelector('.pending-log'),rows=[...card.querySelectorAll('.activity-row')];return card.querySelector('.activity-logs').hidden&&rows.length>=2&&rows.some(row=>row.querySelector('.activity-row-label')?.textContent==='Using REA')&&rows.some(row=>row.dataset.state==='running')&&rows.every(row=>!row.querySelector('.activity-row-detail'))&&card.querySelector('[role="log"]').textContent.includes('fixture_tool')})()`), 'Refreshing restores the current live process, previous actions and closed logs');
  check(await evaluate(`document.querySelector('.goal-label')?.textContent==='Inspect main and helper'&&!document.querySelector('.goal-label input').checked`), 'The active goal survives a refresh during analysis');
  await wait(`/^1m \\d{2}s$/.test(document.querySelector('.pending-elapsed')?.textContent)`);
  check(true, 'Refreshing restores elapsed time from the running job rather than restarting at zero');
  check(await evaluate(`(() => {const b=document.getElementById('chatSendBtn'),card=document.querySelector('.pending-log');return b.getAttribute('aria-label')==='Stop analysis'&&!b.disabled&&getComputedStyle(b.querySelector('.chat-stop-icon')).display!=='none'&&getComputedStyle(b.querySelector('.chat-send-icon')).display==='none'&&card.querySelectorAll('.activity-summary').length===1&&card.querySelector('.activity-summary').tagName==='BUTTON'&&card.querySelector('.activity-summary').getAttribute('aria-controls').startsWith('activity-logs-')})()`), 'A restored running job turns the composer arrow into Stop while the activity card owns the single log toggle');
  await evaluate(`document.getElementById('inspectBtn').click();document.getElementById('inspectFollow').click()`);
  await wait(`document.getElementById('inspectSource').textContent.includes('Live preview')`);
  check(await evaluate(`document.getElementById('inspectViewer').textContent.includes('helper')`), 'Follow agent replays the latest public tool result during a job');
  release();
  await wait(`document.getElementById('chatMessages').textContent.includes('Verified answer 1') && !document.querySelector('#chatSendBtn[data-mode="stop"]')`);
  await wait(`document.querySelectorAll('.chat-index-marker').length===1`);
  check(await evaluate(`!document.getElementById('chatIndex').hidden&&document.querySelector('.chat-index-marker').getAttribute('aria-label').includes('Explain main')&&document.querySelector('.chat-index-marker').getAttribute('aria-controls')===document.querySelector('[data-chat-role="user"]').id`), 'The chat index has one named shortcut per sent message and excludes failed starts and assistant replies');
  await wait(`document.getElementById('chatSendBtn').hidden`);
  check(await evaluate(`document.getElementById('chatSendBtn').getAttribute('aria-label')==='Send message'&&!document.getElementById('chatSendBtn').disabled&&document.getElementById('chatSendBtn').hidden&&!document.querySelector('.activity-message')`), 'Completing an analysis removes the live card and hides Send when the draft is empty');
  check(await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),rows=[...card.querySelectorAll('.activity-row')],labels=[...card.querySelectorAll('.activity-row-label')],details=card.querySelector('.activity-logs-details'),body=card.querySelector('.activity-body'),toggle=card.querySelector('.activity-summary');const cs=getComputedStyle(card),second=rows[1]?getComputedStyle(rows[1]):null;return card.dataset.state==='done'&&!card.querySelector('.activity-title,.activity-head')&&!card.querySelector('.thinking-dot')&&!card.classList.contains('is-collapsed')&&body&&!body.hidden&&toggle.getAttribute('aria-expanded')==='true'&&toggle.getAttribute('aria-controls')===body.id&&toggle.getAttribute('title')==='Minimize activity'&&cs.maxWidth==='500px'&&cs.boxShadow==='none'&&cs.animationName==='activityCardIn'&&rows.every(row=>getComputedStyle(row).animationName==='activityRowIn')&&second&&parseFloat(second.animationDelay)>0&&getComputedStyle(card.querySelector('.activity-glyph')).animationName==='activityGlyphIn'&&/^(?:\\d+ms|\\d+(?:\\.\\d+)?s|\\d+m \\d{2}s)$/.test(card.querySelector('.pending-elapsed').textContent)&&rows.length>=2&&rows.some(row=>row.querySelector('.activity-row-label').textContent==='AI thinking')&&rows.some(row=>row.querySelector('.activity-row-label').textContent==='Using REA')&&rows.every(row=>!row.querySelector('.activity-row-detail'))&&labels.every(label=>{const style=getComputedStyle(label);return style.fontSize==='13px'&&style.fontWeight==='700'})&&details&&!details.open&&card.getBoundingClientRect().right<=innerWidth&&document.documentElement.scrollWidth<=innerWidth&&card.textContent.includes('Checking main and helper before verifying the result.')})()`), 'A completed analysis adds matching big bold process rows to the minimizable saved card with closed logs');
  await evaluate(`document.querySelector('.activity-card--saved .activity-summary').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),body=card.querySelector('.activity-body'),toggle=card.querySelector('.activity-summary');return card.classList.contains('is-collapsed')&&body.hidden&&toggle.getAttribute('aria-expanded')==='false'&&toggle.getAttribute('title')==='Expand activity'})()`), 'Clicking the saved activity header minimizes its process box');
  await evaluate(`document.querySelector('.activity-card--saved .activity-summary').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),body=card.querySelector('.activity-body'),toggle=card.querySelector('.activity-summary');return !card.classList.contains('is-collapsed')&&!body.hidden&&toggle.getAttribute('aria-expanded')==='true'&&toggle.getAttribute('title')==='Minimize activity'})()`), 'Clicking again expands the saved process box');
  await evaluate(`document.querySelector('.activity-card--saved .activity-logs-details > summary').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),details=card.querySelector('.activity-logs-details'),logs=card.querySelector('.activity-logs');return details.open&&getComputedStyle(logs).animationName==='activityLogsIn'&&logs.querySelector('[role="log"]').textContent.includes('fixture_tool')&&logs.querySelector('[role="log"]').textContent.includes('<img src=x')&&logs.querySelector('[role="log"]').textContent.length>80&&!window.__activityXss&&!card.querySelector('.activity-row-detail img,.activity-log-lines img')&&card.getBoundingClientRect().right<=innerWidth&&document.documentElement.scrollWidth<=innerWidth})()`), 'Opening Logs in the saved activity box shows persisted analysis logs safely');
  await evaluate(`document.querySelector('.activity-card--saved .activity-logs-details > summary').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),thinkingRows=[...card.querySelectorAll('.activity-row--thinking')];return thinkingRows.length>=2&&thinkingRows.every(row=>{const toggle=row.querySelector('.activity-thinking-toggle'),steps=row.querySelector('.activity-thinking-steps');return !!toggle&&toggle.getAttribute('aria-expanded')==='false'&&steps.hidden})})()`), 'Saved activity keeps each AI thinking phase collapsed');
  await evaluate(`document.querySelector('.activity-card--saved .activity-thinking-toggle').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),toggle=card.querySelector('.activity-thinking-toggle'),steps=card.querySelector('.activity-thinking-steps');return !steps.hidden&&toggle.getAttribute('aria-expanded')==='true'&&steps.textContent.includes('Checking main and helper before verifying the result.')&&steps.querySelectorAll('.activity-thinking-step').length>=1&&!steps.querySelector('img')&&!window.__activityXss})()`), 'Saved AI thinking expands to show its stored steps');
  await evaluate(`document.querySelector('.activity-card--saved .activity-thinking-toggle').click()`);
  check(await evaluate(`document.querySelector('.goal-label input').checked&&document.getElementById('goalCount').textContent==='1/1'&&document.querySelector('.activity-card--saved').textContent.includes('Goal reached: Inspect main and helper')&&document.getElementById('runGoalsBtn').disabled`), 'A verified model review checks the goal off and saves its completion in activity history');
  check(await evaluate(`(() => {const g=document.querySelector('.answer-evidence-group');return !!g&&!g.open&&g.querySelector('summary').textContent.includes('Evidence (2)')&&g.querySelectorAll(':scope > .answer-evidence-list > .answer-evidence').length===2&&[...g.querySelectorAll('.answer-evidence-list .answer-evidence summary')].map(x=>x.textContent.trim().slice(0,1)).join(',')==='1,2'})()`), 'Repeated tool evidence is collapsed under one numbered Evidence group');
  const plainSections = await evaluate(`(() => {const probe=document.createElement('details');probe.className='answer-evidence-group';document.body.append(probe);const nodes=[probe,...document.querySelectorAll('.answer-evidence-group,.answer-evidence')];const result=nodes.map(node=>{const s=getComputedStyle(node);return{class:node.className,bg:s.backgroundColor,border:s.borderTopWidth}});probe.remove();return result})()`);
  const activityStyle = await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),s=getComputedStyle(card);return{bg:s.backgroundColor,border:s.borderTopWidth,radius:s.borderTopLeftRadius}})()`);
  const sectionMarkup = await evaluate(`fetch('/app.js').then(response=>response.text())`);
  check(plainSections.length>=3&&plainSections.every(s=>s.bg==='rgba(0, 0, 0, 0)'&&s.border==='0px')&&activityStyle.bg!=='rgba(0, 0, 0, 0)'&&activityStyle.border==='1px'&&activityStyle.radius==='12px'&&sectionMarkup.includes('class="activity-card activity-card--saved"')&&!sectionMarkup.includes('class="tool-timeline mb-2"'), `The activity card is a rounded bordered box while evidence sections stay plain (${JSON.stringify({activityStyle,plainSections})})`);
  check(await evaluate(`(() => { const m=document.querySelector('.markdown-body');return !!m.querySelector('h1')&&!!m.querySelector('h2')&&m.querySelectorAll('ul li').length===2&&m.querySelectorAll('ol li').length===2&&!!m.querySelector('table th')&&!!m.querySelector('blockquote')&&!!m.querySelector('pre code')&&!!m.querySelector('.code-copy')&&!!m.querySelector('strong')&&!!m.querySelector('em') })()`), 'Markdown headings, lists, tables, quotes, emphasis and code blocks render as HTML');
  check(await evaluate(`(()=>{const chart=document.querySelector('.assistant-answer .chat-chart'),svg=chart?.querySelector('svg');return !!chart&&svg?.namespaceURI==='http://www.w3.org/2000/svg'&&svg.getAttribute('role')==='img'&&chart.querySelector('.chat-chart-title').textContent==='File entropy by offset'&&chart.querySelectorAll('circle').length===${entropyPointCount}&&chart.querySelector('.chat-chart-scroll').tabIndex===0&&!document.querySelector('code.language-reva-chart')&&[...svg.querySelectorAll('.chat-chart-tick')].some(t=>t.textContent==='8')&&[...svg.querySelectorAll('.chat-chart-tick')].some(t=>t.textContent==='0x0')})()`), 'A model reply renders the real entropy tool output as an inline SVG with file offsets and a 0–8 scale');
  await evaluate(`document.querySelector('.chat-chart-data summary').focus()`);
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  check(await evaluate(`document.querySelector('.chat-chart-data').open&&document.querySelectorAll('.chat-chart-data tbody tr').length===${entropyPointCount}&&document.querySelector('.chat-chart-data th').scope==='col'`), 'Keyboard users can open the exact measured chart values in a native data table');
  await evaluate(`document.querySelector('.chat-chart-data').open=false`);
  const chartSafety = await evaluate(String.raw`(async () => {
    const { renderMarkdown } = await import('/markdown.js');
    const root = document.createElement('div');
    const fence = value => '\x60\x60\x60reva-chart\n' + JSON.stringify(value) + '\n\x60\x60\x60';
    const chart = { type: 'bar', title: '<svg onload="window.chartXss=true">', xLabel: 'Region', yLabel: 'Bytes', series: [
      { name: '<img src=x onerror="window.chartXss=true">', points: [['<script>bad()</script>', -2], ['Code', 4]] },
      { name: 'After', points: [['<script>bad()</script>', -1], ['Code', 2]] },
    ] };
    root.innerHTML = renderMarkdown(fence(chart) + '\n\n' + fence({ type: 'line', series: [{ points: [[0, 'bad']] }] }));
    return {
      bars: root.querySelectorAll('.chat-chart rect').length,
      series: root.querySelectorAll('.chat-chart-legend li').length,
      safe: !root.querySelector('script,img,[onload],[onerror],foreignObject,iframe') && !window.chartXss,
      literal: root.querySelector('.chat-chart-title').textContent === chart.title,
      invalidVisible: !!root.querySelector('pre code.language-reva-chart'),
      barsPositive: [...root.querySelectorAll('rect')].every(r => Number(r.getAttribute('height')) >= 0),
    };
  })()`);
  check(chartSafety.bars===4&&chartSafety.series===2&&chartSafety.barsPositive, 'Grouped bar charts render positive and negative values with a series legend');
  check(chartSafety.safe&&chartSafety.literal&&chartSafety.invalidVisible, 'Chart labels stay inert text and malformed graph blocks remain readable code');
  const chartViewport = await evaluate(`({width:innerWidth,height:innerHeight,light:document.documentElement.classList.contains('light'),sidebarCollapsed:document.getElementById('sessionSidebar').classList.contains('is-collapsed')})`);
  await testInspector({ check, evaluate, wait, tab, output, viewport: chartViewport, binary });
  await evaluate(`if(!document.getElementById('sessionSidebar').classList.contains('is-collapsed'))document.getElementById('sidebarCollapseBtn').click()`);
  for (const theme of ['dark', 'light']) {
    for (const width of [1440, 390]) {
      await tab('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 600 });
      await evaluate(`document.documentElement.classList.toggle('light',${theme === 'light'});document.documentElement.classList.toggle('dark',${theme === 'dark'});document.querySelector('.chat-chart').scrollIntoView({block:'center'});Promise.race([Promise.allSettled(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished)),new Promise(resolve=>setTimeout(resolve,500))])`);
      const layout = await evaluate(`(()=>{const chart=document.querySelector('.chat-chart'),scroll=chart.querySelector('.chat-chart-scroll'),rect=scroll.getBoundingClientRect(),svg=scroll.querySelector('svg');return{fits:rect.left>=0&&rect.right<=innerWidth&&document.documentElement.scrollWidth<=innerWidth,readable:svg.getBoundingClientRect().width>=560,scrolls:scroll.scrollWidth>scroll.clientWidth,color:getComputedStyle(svg.querySelector('.chart-series-0')).color,labels:[...svg.querySelectorAll('.chat-chart-label')].map(t=>t.textContent)}})()`);
      check(layout.fits&&layout.readable&&(width>=600||layout.scrolls)&&layout.color===(theme==='light'?'rgb(4, 120, 87)':'rgb(52, 211, 153)')&&layout.labels.includes('Shannon entropy (bits/byte)'), `Entropy graphs fit ${theme} chat at ${width}px with readable axes and contained mobile scrolling (${JSON.stringify(layout)})`);
      const screenshot = await tab('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(output, `reva-entropy-chart-${theme}-${width}.png`), Buffer.from(screenshot.data, 'base64'));
    }
  }
  await tab('Emulation.setDeviceMetricsOverride', { width: chartViewport.width, height: chartViewport.height, deviceScaleFactor: 1, mobile: chartViewport.width < 600 });
  await evaluate(`document.documentElement.classList.toggle('light',${chartViewport.light});document.documentElement.classList.toggle('dark',${!chartViewport.light});if(document.getElementById('sessionSidebar').classList.contains('is-collapsed')!==${chartViewport.sidebarCollapsed})document.getElementById('sidebarCollapseBtn').click()`);
  const answerColors = await evaluate(`(() => {const root=document.documentElement,a=document.querySelector('.assistant-answer'),quote=a.querySelector('blockquote'),was=root.classList.contains('light');root.classList.remove('light');const dark={bg:getComputedStyle(a).backgroundColor,fg:getComputedStyle(a).color,border:getComputedStyle(a).borderTopWidth,quote:getComputedStyle(quote).color};root.classList.add('light');const light={bg:getComputedStyle(a).backgroundColor,fg:getComputedStyle(a).color,border:getComputedStyle(a).borderTopWidth,quote:getComputedStyle(quote).color};root.classList.toggle('light',was);return{dark,light}})()`);
  check(answerColors.dark.bg==='rgba(0, 0, 0, 0)'&&answerColors.dark.border==='0px'&&answerColors.dark.fg==='rgb(212, 212, 216)'&&answerColors.dark.quote==='rgb(161, 161, 170)'&&answerColors.light.bg==='rgba(0, 0, 0, 0)'&&answerColors.light.border==='0px'&&answerColors.light.fg==='rgb(39, 39, 42)'&&answerColors.light.quote==='rgb(82, 82, 91)', `Assistant replies stay transparent and readable in both themes (${JSON.stringify(answerColors)})`);
  check(await evaluate(`(() => {const user=[...document.querySelectorAll('.msg-enter .msg-body')].find(node=>node.textContent.includes('Explain main'));return !!user&&getComputedStyle(user).backgroundColor!=='rgba(0, 0, 0, 0)'&&getComputedStyle(user).borderRadius!=='0px'})()`), 'User messages retain their boxed chat bubble');
  check(await evaluate(`(() => {const chat=document.getElementById('chatMessages'),style=getComputedStyle(chat),thumb=getComputedStyle(chat,'::-webkit-scrollbar-thumb');return style.scrollbarWidth==='thin'&&style.scrollbarGutter==='stable'&&thumb.borderRadius==='999px'})()`), 'Chat scrollbar uses the slim rounded custom thumb');
  check(await evaluate(`(() => {const u=document.getElementById('uploadProgress'),f=document.getElementById('fileUploadProgress');return !!u&&u.getAttribute('role')==='progressbar'&&u.getAttribute('aria-valuenow')==='0'&&!!f&&f.getAttribute('role')==='progressbar'&&getComputedStyle(document.getElementById('uploadProgressFill')).backgroundColor==='rgb(16, 185, 129)'})()`), 'Upload progress bars expose accessible percentages and a green fill');
  check(await evaluate(`(() => {const input=document.getElementById('addFileInput'),copy=document.getElementById('filePanel').textContent;return input.multiple&&!input.accept&&copy.includes('FILES')})()`), 'File picker accepts multiple file types, including archive and regular-file selections');
  const exportHeader = await evaluate(`(()=>{const root=document.documentElement,summary=document.querySelector('#fileSidebar .findings-panel > summary'),panel=document.getElementById('filePanel'),wasLight=root.classList.contains('light');const colors=()=>{summary.getAnimations().forEach(animation=>animation.finish());return{background:getComputedStyle(summary).backgroundColor,text:getComputedStyle(summary).color}};root.classList.remove('light');const dark=colors();root.classList.add('light');const light=colors();root.classList.toggle('light',wasLight);return{label:summary.textContent,outsideFiles:!panel.contains(summary),aboveFiles:summary.getBoundingClientRect().bottom<panel.getBoundingClientRect().top,dark,light}})()`);
  check(exportHeader.label==='Export'&&exportHeader.outsideFiles&&exportHeader.aboveFiles&&exportHeader.dark.background==='rgb(244, 244, 245)'&&exportHeader.dark.text==='rgb(24, 24, 27)'&&exportHeader.light.background==='rgb(39, 39, 42)'&&exportHeader.light.text==='rgb(250, 250, 250)', `Export has its own box above and outside Files with inverse theme colors (${JSON.stringify(exportHeader)})`);
  check(await evaluate(`(() => {const input=document.getElementById('addFileInput'),click=input.click;let opened=false;input.click=()=>{opened=true};document.getElementById('chatAttachBtn').click();input.click=click;return opened})()`), 'The composer plus button opens the session file picker');
  const filePanelHeight = await evaluate(`document.getElementById('filePanel').offsetHeight`);
  check(await evaluate(`document.getElementById('filePanel').getBoundingClientRect().height<document.querySelector('#workbenchView > div').getBoundingClientRect().height-40`), 'The files panel fits its contents instead of filling the chat height');
  await evaluate(`document.querySelector('.code-inspect').click();document.querySelector('[data-view="strings"]').click();document.querySelector('.code-inspect').click();document.getElementById('inspectClose').click()`);
  await evaluate(`(() => {const transfer=new DataTransfer();transfer.items.add(new File(['Composer upload fixture'], 'composer-notes.txt',{type:'text/plain'}));const input=document.getElementById('addFileInput');input.files=transfer.files;input.dispatchEvent(new Event('change'))})()`);
  await wait(`document.getElementById('filePanelList').textContent.includes('composer-notes.txt')&&document.getElementById('fileUploadStatus').classList.contains('hidden')`);
  await evaluate(`document.getElementById('inspectBtn').click()`);
  check(await evaluate(`document.getElementById('inspectorPanel').open&&document.getElementById('inspectViewer').textContent.includes('int main')&&document.getElementById('inspectFile').options.length===2`), 'Existing chat code remains inspectable after adding another session file');
  await evaluate(`document.getElementById('inspectBack').click()`);
  check(await evaluate(`document.querySelector('[data-view="strings"]').ariaPressed==='true'`), 'Back returns to the most recent location after a file refresh and repeated visits to the same code');
  await evaluate(`document.getElementById('inspectClose').click()`);
  check(sessions.get(id).files.some(file=>file.relPath==='composer-notes.txt')&&await evaluate(`document.getElementById('filePanel').offsetHeight>${filePanelHeight}+20`), 'Uploading from the composer adds a real sandbox file and grows the files panel to fit it');
  await evaluate(`window.__fileConfirm=window.confirm;window.confirm=()=>true;document.querySelector('#filePanelList button[data-rel-path="composer-notes.txt"]').click();window.confirm=window.__fileConfirm`);
  await wait(`!document.getElementById('filePanelList').textContent.includes('composer-notes.txt')`);
  const removedFilePanel = await evaluate(`(() => {const panel=document.getElementById('filePanel');return{height:panel.offsetHeight,children:[...panel.children].map(child=>({id:child.id,height:child.offsetHeight,display:getComputedStyle(child).display}))}})()`);
  check(Math.abs(removedFilePanel.height-filePanelHeight)<2, `Removing an uploaded file shrinks the panel back to its content height (before ${filePanelHeight}, after ${JSON.stringify(removedFilePanel)})`);
  await evaluate(`document.getElementById('filePanelToggleBtn').click()`);
  await wait(`document.getElementById('filePanel').classList.contains('is-collapsed')`);
  check(await evaluate(`getComputedStyle(document.getElementById('filePanelList')).display==='none'&&getComputedStyle(document.querySelector('#fileSidebar > .findings-panel')).display!=='none'`), 'Collapsing Files hides its list while the separate Export box stays available');
  await evaluate(`document.getElementById('filePanelToggleBtn').click()`);
  await evaluate(`new Promise(resolve=>setTimeout(resolve,360))`);
  check(await evaluate(`Math.abs(document.getElementById('filePanel').offsetHeight-${filePanelHeight})<2&&document.getElementById('filePanel').style.height===''`), 'Expanding restores the natural panel height so future file changes keep resizing it');
  const dropTarget = await evaluate(`(() => {const panel=document.getElementById('filePanel'),event=new Event('dragover',{bubbles:true,cancelable:true});Object.defineProperty(event,'dataTransfer',{value:{types:['Files']}});panel.dispatchEvent(event);const style=getComputedStyle(panel),active={class:panel.classList.contains('drop-target'),outline:style.outlineColor,prevented:event.defaultPrevented};panel.dispatchEvent(new Event('dragleave',{bubbles:true}));return{active,cleared:!panel.classList.contains('drop-target')}})()`);
  check(dropTarget.active.class&&dropTarget.active.prevented&&dropTarget.active.outline==='rgb(52, 211, 153)'&&dropTarget.cleared, `Files panel highlights as a drag-and-drop target and resets afterward (${JSON.stringify(dropTarget)})`);
  check(await evaluate(`!window.xssExecuted && !document.querySelector('.markdown-body script,.markdown-body [onerror],.markdown-body a[href^="javascript:"]')`), 'Unsafe Markdown HTML and links are sanitized');
  check(await evaluate(`(() => {const c=document.querySelector('.shared-artifact-item'),a=c?.querySelector('.shared-artifact-link'),p=c?.querySelector('.shared-artifact-preview');return !!c&&c.getAttribute('aria-label')==='Shared file: regme.patch'&&a?.download==='regme.patch'&&a.href.endsWith('/api/sessions/${id}/artifacts/a_fixture')&&a.textContent==='regme.patch1.0 KB'&&!c.querySelector('.shared-artifact-icon,.shared-artifact-download-label')&&getComputedStyle(a).borderTopLeftRadius==='999px'&&getComputedStyle(p).borderTopRightRadius==='999px'&&p?.getAttribute('aria-label')==='Preview regme.patch'})()`), 'Shared patch keeps only its name and size in a rounded download control with a separate preview action');
  await evaluate(`document.querySelector('.evidence-link').click()`);
  check(await evaluate(`(() => {const link=document.querySelector('.evidence-link'),target=document.getElementById('evidence-'+link.dataset.evidence),group=target?.closest('.answer-evidence-group');return !!target?.open&&!!group?.open})()`), 'Markdown citation opens the Evidence group and its exact numbered item');
  check(await evaluate(`[...document.querySelectorAll('.activity-card--saved .activity-row')].filter(row=>row.querySelector('.activity-row-label')?.textContent==='Using REA').length >= 1 && [...document.querySelectorAll('.activity-card--saved .activity-log-lines')].some(node=>node.textContent.includes('fixture_tool'))`), 'The saved activity stack keeps one minimal REA row while logs retain repeated calls');
  await tab('Page.navigate', { url: base });
  await wait(`document.querySelector('.pin-evidence')`);
  check(await evaluate(`document.getElementById('chatMessages').textContent.includes('primary') && document.getElementById('chatMessages').textContent.includes('20 tokens')`), 'Actual model and accumulated usage survive reload');
  check(await evaluate(`document.querySelectorAll('.chat-chart svg').length===1&&document.querySelectorAll('.chat-chart-data tbody tr').length===${entropyPointCount}`), 'Inline entropy graphs and their exact measured data survive a full chat reload');
  check(await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),rows=[...card.querySelectorAll('.activity-row')],details=card.querySelector('.activity-logs-details'),body=card.querySelector('.activity-body'),toggle=card.querySelector('.activity-summary');return card.dataset.state==='done'&&!card.querySelector('.activity-title,.activity-head')&&!card.querySelector('.thinking-dot')&&!card.classList.contains('is-collapsed')&&!body.hidden&&!details.open&&rows.length>=2&&rows.some(row=>row.querySelector('.activity-row-label')?.textContent==='Using REA')&&rows.every(row=>!row.querySelector('.activity-row-detail'))&&toggle.getAttribute('aria-controls')===body.id&&getComputedStyle(card).animationName==='activityCardIn'})()`), 'The completed activity card, minimal process rows and closed logs survive a full reload');
  await evaluate(`document.querySelector('.activity-card--saved .activity-logs-details > summary').click()`);
  check(await evaluate(`(() => {const card=document.querySelector('.activity-card--saved'),details=card.querySelector('.activity-logs-details'),logs=card.querySelector('.activity-logs');return details.open&&logs.querySelector('[role="log"]').textContent.includes('fixture_tool')&&logs.querySelector('[role="log"]').textContent.includes('FIXTURE_EVIDENCE main')})()`), 'Persisted activity logs still open with tool details after reload');
  await evaluate(`document.querySelector('.activity-card--saved .activity-logs-details > summary').click()`);
   await evaluate(`document.querySelector('.pin-evidence').click();document.getElementById('findingText').value='Persistent finding';document.getElementById('findingVerified').checked=true;document.getElementById('findingSeverity').value='critical';document.getElementById('findingConfidence').value='92';document.getElementById('findingLocation').value='main+0x20';document.getElementById('findingCwe').value='CWE-4321';document.getElementById('findingReproduction').value='Repeat with fixture input';window.__findingPost=null;const originalFetch=window.fetch.bind(window);window.fetch=async(input,init)=>{if(String(input).endsWith('/findings')&&init?.method==='POST')window.__findingPost=JSON.parse(init.body);return originalFetch(input,init)};document.getElementById('findingForm').requestSubmit()`);
   await wait(`document.querySelector('.saved-finding')`);
   check(await evaluate(`(() => {const f=window.__findingPost;return f?.text==='Persistent finding'&&f.status==='verified'&&f.severity==='critical'&&f.confidence===92&&f.location==='main+0x20'&&f.cwe==='CWE-4321'&&f.reproduction==='Repeat with fixture input'})()`), 'Finding form submits legacy fields and optional severity, confidence, location, CWE and reproduction');
   await wait(`[...document.querySelectorAll('.saved-finding')].some(row=>row.textContent.includes('Persistent finding')&&row.textContent.includes('ATT&CK: T1071.001'))`);
   check(true, 'Saving a new finding automatically maps it to ATT&CK and shows the tag');
  mode = 'empty';
  await evaluate(`document.querySelector('.msg-regenerate').click()`);
   await wait(`!document.getElementById('notifBadge').classList.contains('hidden') && document.getElementById('notifList').textContent.includes('Analysis incomplete') && !document.querySelector('#chatSendBtn[data-mode="stop"]')`);
  check(await evaluate(`document.getElementById('chatMessages').textContent.includes('Verified answer 1')`), 'Failed regeneration preserves the original answer');
  mode = 'normal';
  await evaluate(`document.getElementById('notifBtn').click();document.querySelector('#notifList .notif-retry').click()`);
   await wait(`document.querySelector('.answer-version') && !document.querySelector('#chatSendBtn[data-mode="stop"]')`);
  check(await evaluate(`document.querySelectorAll('.answer-version option').length === 2`), 'Successful regeneration produces two selectable answer versions');
  await evaluate(`const select=document.querySelector('.answer-version');select.value='0';select.dispatchEvent(new Event('change',{bubbles:true}))`);
  await wait(`document.getElementById('chatMessages').textContent.includes('Verified answer 1')`);
  check(true, 'An earlier answer version can be restored');
   await tab('Page.navigate', { url: base });
   await wait(`document.querySelector('.answer-version')`);
   check(await evaluate(`document.getElementById('findingsList').textContent.includes('Persistent finding')`), 'Saved findings survive reload');
   check(await evaluate(`(() => {const row=[...document.querySelectorAll('.saved-finding')].find(el=>el.textContent.includes('Metadata fixture'));return !!row&&['Severity: high','Confidence: 84%','Location: main+0x10','CWE: CWE-1234','Reproduction: Use the fixture input'].every(t=>row.textContent.includes(t))})()`), 'Saved finding metadata renders without HTML injection');
   check(await evaluate(`(() => {const row=[...document.querySelectorAll('.saved-finding')].find(el=>el.textContent.includes('Legacy finding'));return !!row&&row.textContent.includes('Verified by user')&&!row.querySelector('.finding-meta')})()`), 'Legacy findings without optional metadata remain readable');
   check(await evaluate(`(() => {const links=[...document.querySelectorAll('#findingsExport a')];return links.map(a=>a.textContent).join(',')==='JSON,MD,SARIF'&&links.every(a=>a.href.includes('/api/sessions/${id}/findings/export?format='))&&links.map(a=>new URL(a.href).searchParams.get('format')).join(',')==='json,markdown,sarif'})()`), 'Saved findings expose compact JSON, Markdown and SARIF export links');
  await evaluate(`document.getElementById('inspectBtn').click()`);
  await wait(`document.getElementById('inspectorPanel').open`);
  await evaluate(`document.getElementById('tabMitre').click()`);
  await wait(`document.querySelector('#mitreBody .mitre-summary')`);
  check(await evaluate(`(() => {const body=document.getElementById('mitreBody'),summary=body.querySelector('.mitre-summary')?.textContent||'',map=body.querySelector('.mitre-top .ws-primary');return document.getElementById('tabMitre').getAttribute('aria-selected')==='true'&&!body.hidden&&summary==='1/3 findings mapped · 1 tactics covered'&&map?.textContent==='Map 2 with AI'&&!map.disabled})()`), 'MITRE view opens scoped to the findings already mapped automatically');
  await evaluate(`document.querySelector('#mitreBody .mitre-top .ws-primary').click()`);
  await wait(`document.querySelector('#mitreBody .mitre-summary')?.textContent==='3/3 findings mapped · 2 tactics covered'`);
  check(await evaluate(`(() => {const body=document.getElementById('mitreBody'),rows=[...body.querySelectorAll('.mitre-technique')],tagged=rows.filter(row=>row.classList.contains('mitre-tagged')),tids=tagged.map(row=>row.querySelector('.mitre-tid')?.textContent),findings=body.querySelector('.mitre-findings');return tids.includes('T1059.001')&&tids.includes('T1071.001')&&findings?.textContent.includes('Findings (3)')&&!findings?.textContent.includes('unmapped')&&!body.querySelector('.mitre-findings img')})()`), 'Map with AI tags the remaining findings and refreshes the ATT&CK matrix and findings panel');
  await evaluate(`[...document.querySelectorAll('#mitreBody .mitre-technique')].find(row=>row.querySelector('.mitre-tid')?.textContent==='T1059.001').click()`);
  await wait(`document.querySelector('#mitreBody .mitre-detail-card')`);
  check(await evaluate(`(() => {const card=document.querySelector('#mitreBody .mitre-detail-card'),link=card?.querySelector('a');return !!card&&card.querySelector('h4')?.textContent.includes('PowerShell')&&card.textContent.includes('Tagged by 1 finding')&&card.textContent.includes('Verified')&&card.textContent.includes('Legacy finding')&&card.querySelector('.mitre-description')?.textContent&&!card.querySelector('.mitre-description script,.mitre-description img')&&link?.href==='https://attack.mitre.org/techniques/T1059.001'})()`), 'Opening a mapped technique shows its ATT&CK details and the finding that tags it');
  await evaluate(`[...document.querySelectorAll('#mitreBody button')].find(button=>button.textContent.includes('Matrix')).click()`);
  await wait(`document.querySelector('#mitreBody .mitre-matrix')`);
  await evaluate(`const search=document.querySelector('#mitreBody input[type="search"]');search.value='T1071';search.dispatchEvent(new Event('input'))`);
  await wait(`(() => {const tids=[...document.querySelectorAll('#mitreBody .mitre-technique .mitre-tid')].map(node=>node.textContent);return tids.includes('T1071.001')&&!tids.includes('T1059.001')})()`);
  check(await evaluate(`(() => {const tids=[...document.querySelectorAll('#mitreBody .mitre-technique .mitre-tid')].map(node=>node.textContent);return tids.includes('T1071.001')&&!tids.includes('T1059.001')})()`), 'Filtering the MITRE matrix narrows the visible techniques');
  await evaluate(`document.querySelector('#inspectClose').click()`);
   await evaluate(`document.getElementById('chatInput').value='map to mitre';document.getElementById('chatInput').dispatchEvent(new Event('input'));document.getElementById('chatForm').requestSubmit()`);
   await wait(`document.getElementById('toast').textContent.includes('Mapped 2 findings to MITRE ATT&CK')&&!document.querySelector('#chatSendBtn[data-mode="stop"]')`);
   check(await evaluate(`(() => {const rows=[...document.querySelectorAll('.saved-finding')];return rows.length===5&&rows.some(row=>row.textContent.includes('Obfuscated Files or Information')&&row.textContent.includes('ATT&CK: T1027'))&&rows.some(row=>row.textContent.includes('Scheduled Task')&&row.textContent.includes('ATT&CK: T1053.005'))})()`), 'Asking chat to map to MITRE saves technique-tagged findings and reports the count');
   await evaluate(`document.getElementById('inspectBtn').click();document.getElementById('tabMitre').click()`);
   await wait(`document.querySelector('#mitreBody .mitre-summary')?.textContent.startsWith('5/5 findings mapped')`);
   check(await evaluate(`(() => {const body=document.getElementById('mitreBody'),tids=[...body.querySelectorAll('.mitre-technique.mitre-tagged .mitre-tid')].map(node=>node.textContent);return tids.includes('T1027')&&tids.includes('T1053.005')&&body.querySelector('.mitre-findings')?.textContent.includes('Findings (5)')})()`), 'Chat MITRE mapping populates the ATT&CK matrix and findings list');
   await evaluate(`document.getElementById('inspectClose').click()`);
      check(await evaluate(`!!document.getElementById('decisionHelpBtn')&&!!document.querySelector('#appHeader #inspectBtn')&&document.querySelectorAll('#quickPrompts button').length===6`), 'Workspace is separate from quick prompts');
    await evaluate(`document.getElementById('chatInput').value='';document.getElementById('decisionHelpBtn').focus();document.getElementById('decisionHelpBtn').click()`);
    check(await evaluate(`document.activeElement===document.getElementById('chatInput')&&document.getElementById('toast').textContent.includes('Describe your situation')`), 'Decision helper prompts for a situation and returns focus to the chat input');
    await evaluate(`window.__originalFetch=window.fetch.bind(window);window.__decisionPayload=null;window.fetch=async(input,init)=>{if(String(input).endsWith('/ask/async'))window.__decisionPayload=JSON.parse(init.body);return window.__originalFetch(input,init)};document.getElementById('chatInput').value='I made a patch and keygen; what should I do first?';document.getElementById('decisionHelpBtn').click()`);
    await wait(`document.querySelectorAll('.decision-options .decision-option').length===3&&!document.querySelector('#chatSendBtn[data-mode="stop"]')`);
    check(await evaluate(`(() => {const cards=[...document.querySelectorAll('.decision-option')];return window.__decisionPayload?.decisionMode===true&&cards.length===3&&cards.every(b=>b.type==='button'&&b.querySelector('.decision-option-label')?.textContent&&b.querySelector('.decision-option-description')?.textContent)&&!document.querySelector('.markdown-body .language-reva-decision')})()`), 'Decision mode sends its flag and renders model choices as accessible buttons, not raw JSON');
    await evaluate(`document.querySelectorAll('.decision-option')[1].focus();document.querySelectorAll('.decision-option')[1].click()`);
    await wait(`Array.from(document.querySelectorAll('#chatMessages .msg-body')).some(el=>el.textContent==='Test the keygen locally.')&&!document.querySelector('#chatSendBtn[data-mode="stop"]')`);
    check(true, 'Choosing a recommendation submits its reply through normal chat');
    await evaluate(`window.fetch=window.__originalFetch`);
    check(await evaluate(`(() => {const f=document.getElementById('findingForm');return f.elements.findingSeverity.options.length===6&&f.elements.findingConfidence.min==='0'&&f.elements.findingConfidence.max==='100'&&f.elements.findingLocation.maxLength===200&&f.elements.findingReproduction.maxLength===2000&&f.elements.findingCwe.maxLength===10&&f.elements.findingCwe.pattern==='CWE-[1-9][0-9]{0,5}'})()`), 'Finding metadata controls expose bounded accessible fields');
  {
    await evaluate(`window.__chatIndexOriginalCount=document.querySelectorAll('[data-chat-role="user"]').length;for(let i=0;i<36;i++){const message=document.createElement('div');message.dataset.chatRole='user';message.dataset.indexFixture='true';message.tabIndex=-1;message.className='msg-enter';message.style.minHeight='110px';const body=document.createElement('div');body.className='msg-body';body.textContent=i===0?'Index fixture 00 <img src=x onerror=alert(1)>':'Index fixture '+String(i).padStart(2,'0')+' — find this earlier question';message.append(body);document.getElementById('chatMessages').append(message)}`);
    await wait(`document.querySelectorAll('.chat-index-marker').length===window.__chatIndexOriginalCount+36`);
    await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    check(await evaluate(`document.getElementById('chatIndexMarkers').scrollHeight>document.getElementById('chatIndexMarkers').clientHeight&&document.querySelectorAll('.chat-index-marker[aria-current]').length===1`), 'Long conversations keep all message shortcuts in a bounded scrollable rail with one current position');
    await evaluate(`document.querySelector('.chat-index-marker').focus()`);
    await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    check(await evaluate(`document.activeElement===document.getElementById('chatIndexMarkers').lastElementChild&&!document.getElementById('chatIndexPreview').hidden&&document.getElementById('chatIndexPreview').textContent.includes('Index fixture 35')`), 'Keyboard navigation reaches the last shortcut and shows its message preview');
    await evaluate(`document.getElementById('chatLibraryBtn').click()`);
    await wait(`document.getElementById('chatLibraryModal').open`);
    check(await evaluate(`document.activeElement===document.getElementById('chatLibrarySearch')&&document.querySelectorAll('.chat-library-result').length===window.__chatIndexOriginalCount+36&&!document.querySelector('#chatLibraryResults img')`), 'The message library focuses search, lists every sent prompt and safely displays HTML as text');
    await evaluate(`document.getElementById('chatLibrarySearch').value='INDEX FIXTURE 23';document.getElementById('chatLibrarySearch').dispatchEvent(new Event('input'))`);
    check(await evaluate(`document.querySelectorAll('.chat-library-result').length===1&&document.getElementById('chatLibraryResults').textContent.includes('Index fixture 23')&&document.getElementById('chatLibraryCount').textContent.startsWith('1 of ')`), 'Library search finds a previous prompt without case sensitivity');
    await tab('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await evaluate(`window.__chatPageScroll=window.scrollY;document.querySelector('.chat-library-result').click()`);
    const jump = await evaluate(`(()=>{const panel=document.getElementById('chatMessages'),message=document.querySelector('[data-chat-jump]'),p=panel.getBoundingClientRect(),m=message.getBoundingClientRect();return{closed:!document.getElementById('chatLibraryModal').open,focused:document.activeElement===message,text:message.textContent,visible:m.top>=p.top&&m.bottom<=p.bottom,onlyChatScrolled:window.scrollY===window.__chatPageScroll}})()`);
    check(jump.closed&&jump.focused&&jump.text.includes('Index fixture 23')&&jump.visible&&jump.onlyChatScrolled, `Choosing a search result jumps and focuses the correct message without scrolling the page (${JSON.stringify(jump)})`);
    await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    check(await evaluate(`document.querySelector('.chat-index-marker[aria-current]').getAttribute('aria-label').includes('Index fixture 23')`), 'Scrolling to a message updates the current shortcut');
    await evaluate(`document.getElementById('chatLibraryBtn').click();document.getElementById('chatLibrarySearch').value='no matching fixture xyz';document.getElementById('chatLibrarySearch').dispatchEvent(new Event('input'))`);
    check(await evaluate(`!document.querySelector('.chat-library-result')&&document.getElementById('chatLibraryResults').textContent==='No messages match your search.'`), 'An unmatched library search provides a clear empty state');
    await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(`!document.getElementById('chatLibraryModal').open`);
    check(await evaluate(`!document.getElementById('chatLibraryModal').open&&document.activeElement===document.getElementById('chatLibraryBtn')`), 'Escape closes the library and returns focus to its opener');
    await evaluate(`document.querySelector('.chat-index-marker').click()`);
    check(await evaluate(`document.getElementById('chatMessages').scrollTop<20&&document.activeElement===document.querySelector('[data-chat-role="user"]')`), 'A dash shortcut jumps directly to the first sent message with reduced motion');
    await evaluate(`document.querySelectorAll('[data-index-fixture]').forEach(message=>message.remove());document.getElementById('chatInput').focus()`);
    await wait(`document.querySelectorAll('.chat-index-marker').length===window.__chatIndexOriginalCount`);
    check(await evaluate(`![...document.querySelectorAll('.chat-index-marker')].some(marker=>marker.getAttribute('aria-label').includes('Index fixture'))`), 'Removing messages clears their shortcuts and search entries');
    await tab('Emulation.setEmulatedMedia', { features: [] });
  }
  for (const width of [1440, 390]) {
    await tab('Emulation.setDeviceMetricsOverride', { width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width === 390 });
    const composerLayout = await evaluate(`(async()=>{const input=document.getElementById('chatInput');input.value='Choose a model';input.dispatchEvent(new Event('input'));await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));await Promise.allSettled(document.getElementById('chatActionSlot').getAnimations().map(animation=>animation.finished));const rect=id=>document.getElementById(id).getBoundingClientRect(),form=rect('chatForm'),draft=rect('chatInput'),model=rect('chatModelBtn'),send=rect('chatSendBtn');const touchTargets=['chatAttachBtn','chatSkillsBtn','chatModelBtn','chatSendBtn'].every(id=>{const r=rect(id);return r.width>=43.5&&r.height>=43.5});return{fits:model.left>=draft.right-1&&send.left>=model.right&&send.right<=form.right,modelHeight:model.height,inputWidth:draft.width,touchTargets,compactModel:innerWidth>=600||(getComputedStyle(document.getElementById('chatModelLabel')).display==='none'&&getComputedStyle(document.querySelector('#chatModelBtn .chat-model-icon')).display==='block')}})()`);
    check(composerLayout.fits&&composerLayout.modelHeight>=43.5&&composerLayout.inputWidth>=80&&composerLayout.touchTargets&&composerLayout.compactModel, `The model selector and Send fit inside the composer with usable draft space and 44px targets at ${width}px (${JSON.stringify(composerLayout)})`);
    if (width === 390) {
      const toastClear = await evaluate(`(async()=>{const toast=document.getElementById('toast'),form=document.getElementById('chatForm'),previous={text:toast.textContent,hidden:toast.classList.contains('hidden')};toast.textContent='Layout check';toast.classList.remove('hidden');await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const t=toast.getBoundingClientRect(),f=form.getBoundingClientRect();const clear=t.bottom<=f.top+.5||t.top>=f.bottom-.5;toast.textContent=previous.text;toast.classList.toggle('hidden',previous.hidden);return{clear,toastBottom:t.bottom,formTop:f.top}})()`);
      check(toastClear.clear, `Toasts sit clear of the composer at ${width}px (${JSON.stringify(toastClear)})`);
    }
    const panelOverflow = await evaluate(`(() => {const panel=document.getElementById('filePanel'),list=document.getElementById('filePanelList'),row=list.firstElementChild;const extras=Array.from({length:40},()=>row.cloneNode(true));list.append(...extras);const result={scrolls:list.scrollHeight>list.clientHeight,contained:panel.offsetHeight<=document.querySelector('#workbenchView > div').clientHeight,viewportBound:innerWidth>=1024||panel.offsetHeight<=innerHeight*.32+1};extras.forEach(extra=>extra.remove());return result})()`);
    check(panelOverflow.scrolls&&panelOverflow.contained&&panelOverflow.viewportBound, `Long file lists scroll within a content-sized panel at ${width}px`);
    const metrics = await evaluate(`(() => { const r=id=>{const e=document.getElementById(id),b=e.getBoundingClientRect();return{x:b.x,y:b.y,width:b.width,height:b.height,right:b.right,bottom:b.bottom,visible:!!e.getClientRects().length}};const a=r('chatSendBtn'),b=r('themeToggleBtn');const logo=document.querySelector('#appHeader img').getBoundingClientRect(),model=r('modelPill');return{width:innerWidth,scrollWidth:document.documentElement.scrollWidth,themeVisible:b.visible,composerOverlap:b.visible&&a.x<b.right&&a.right>b.x&&a.y<b.bottom&&a.bottom>b.y,logoModelOverlap:logo.x<model.right&&logo.right>model.x,cssLoaded:getComputedStyle(document.body).display==='flex'};})()`);
    report.layouts.push(metrics);
    check(metrics.scrollWidth === width && !metrics.composerOverlap && !metrics.logoModelOverlap && metrics.cssLoaded, `Layout works at ${width}px with CDN blocked`);
    const rightDock = await evaluate(`(() => {const panel=document.getElementById('filePanel').getBoundingClientRect(),menu=document.getElementById('userMenuBtn').getBoundingClientRect();return{gap:Math.round(innerWidth-panel.right),panelRight:Math.round(panel.right),menuRight:Math.round(menu.right)}})()`);
    check(rightDock.gap>=0&&rightDock.gap<=12&&Math.abs(rightDock.panelRight-rightDock.menuRight)<=2, `FILES panel and header menu dock at the right edge at ${width}px (${JSON.stringify(rightDock)})`);
    check(await evaluate(`(()=>{const panel=document.getElementById('chatMessages').getBoundingClientRect(),nav=document.getElementById('chatIndex').getBoundingClientRect(),composer=document.getElementById('chatForm').getBoundingClientRect();return nav.right<=panel.right&&nav.left>=panel.left&&nav.bottom<=composer.top&&document.getElementById('chatIndexMarkers').clientHeight<=panel.height})()`), `Message shortcuts stay beside the conversation and clear of the composer at ${width}px`);
    await evaluate(`Promise.race([Promise.allSettled(document.getAnimations().filter(animation=>animation.effect.getTiming().iterations!==Infinity).map(animation=>animation.finished)),new Promise(resolve=>setTimeout(resolve,500))])`);
    const shot = await tab('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(output, `reva-fixed-${width}.png`), Buffer.from(shot.data, 'base64'));
  }
  await evaluate(`document.getElementById('chatInput').value='';document.getElementById('chatInput').dispatchEvent(new Event('input'))`);
  check(report.externalRequests.length === 0, 'Browser assets load entirely from the app');
  await tab('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  check(await evaluate(`getComputedStyle(document.querySelector('#workbenchView > div')).animationName === 'none' && getComputedStyle(document.getElementById('chatInput')).transitionDuration === '0s' && getComputedStyle(document.querySelector('.login-wave--one')).animationName === 'none'`), 'Reduced-motion preference disables entrance, background and control motion');
  check(await evaluate(`(()=>{const input=document.getElementById('chatInput'),button=document.getElementById('chatSendBtn'),model=document.getElementById('chatModelBtn'),slot=document.getElementById('chatActionSlot');input.value='Reduced motion';input.dispatchEvent(new Event('input'));const shown=!button.hidden&&!model.hidden&&!slot.inert&&getComputedStyle(slot).transitionDuration==='0s'&&getComputedStyle(button.querySelector('.chat-send-icon')).animationName==='none';model.focus();input.value='';input.dispatchEvent(new Event('input'));return shown&&button.hidden&&model.hidden&&slot.inert&&document.activeElement===input})()`), 'Reduced motion shows and hides both composer actions immediately while preserving focus and accessibility');
  check(report.errors.length === 0, 'No uncaught browser exceptions');

  const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
  try {
    const { targetId: modelTarget } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId: modelSession } = await send('Target.attachToTarget', { targetId: modelTarget, flatten: true });
    const modelTab = (method, params = {}) => send(method, params, modelSession);
    const modelEvaluate = async expression => {
      const value = await modelTab('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
      return value.result?.value;
    };
    const modelWait = expression => modelEvaluate(`new Promise((resolve,reject) => {const check=()=>{if(${expression}){observer.disconnect();clearTimeout(timer);resolve(true)}};const observer=new MutationObserver(check);const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Timed out waiting for user model UI'))},15000);observer.observe(document,{subtree:true,childList:true,attributes:true});check()})`);
    await modelTab('Runtime.enable'); await modelTab('Network.enable'); await modelTab('Page.enable');
    await modelTab('Network.setCookie', { name: 'reva_session', value: modelPickerToken, url: base });
    await modelTab('Network.setCookie', { name: 'reva_csrf', value: 'browser-test-csrf', url: base });
    await modelTab('Page.navigate', { url: base });
    await modelWait(`document.getElementById('modelPill')&&!document.getElementById('uploadView').classList.contains('hidden')`);
    await modelEvaluate(`document.getElementById('userMenuBtn').click()`);
    const menuFeatures = await modelEvaluate(`({personalVisible:!document.getElementById('menuPersonalModelBtn').classList.contains('hidden'),adminHidden:document.getElementById('menuAdminBtn').classList.contains('hidden')})`);
    check(menuFeatures.personalVisible && menuFeatures.adminHidden, 'Regular users see personal model settings without seeing admin controls');
    await modelEvaluate(`document.getElementById('menuPersonalModelBtn').click()`);
    await modelWait(`document.getElementById('personalModelModal').open`);
    const ownProviderForm = await modelEvaluate(`({enabled:!document.getElementById('personalProvider').disabled&& !document.getElementById('personalSaveModel').disabled,permission:document.getElementById('personalModelPermission').textContent})`);
    check(ownProviderForm.enabled && ownProviderForm.permission.includes('private to your account'), 'Authorized regular users can open and edit their own provider settings');
    await modelEvaluate(`document.getElementById('personalModelClose').click();document.getElementById('modelPill').click()`);
    await modelWait(`document.querySelector('.model-choice[data-model="assigned-model-one"]')&&document.querySelector('.model-choice[data-model="assigned-model-two"]')`);
    const assignedModels = await modelEvaluate(`Array.from(document.querySelectorAll('.model-choice[data-model]')).map(button=>button.dataset.model)`);
    check(assignedModels.includes('assigned-model-one') && assignedModels.includes('assigned-model-two'), 'Regular users can choose among the models assigned by the administrator');
    await modelEvaluate(`document.querySelector('.model-choice[data-model="assigned-model-two"]').click()`);
    await modelWait(`document.getElementById('modelPill').textContent==='assigned-model-two'`);
    await modelEvaluate(`document.getElementById('modelPill').click()`);
    await modelWait(`document.querySelector('.model-choice.model-default')`);
    check(await modelEvaluate(`document.getElementById('modelOptions').textContent.includes('MODELS ALLOWED FOR YOUR ACCOUNT')&&!!document.querySelector('.model-choice[data-model="assigned-model-one"]')&&!!document.querySelector('.model-choice.model-personal')`), 'The model picker labels administrator-allowed models and keeps the personal provider option');
    const groupedPicker = await modelEvaluate(`(()=>{const groups=[...document.querySelectorAll('#modelOptions .model-picker-group')];const label=group=>document.getElementById(group.getAttribute('aria-labelledby'))?.textContent;return{count:groups.length,labels:groups.map(label),defaultInFirst:!!groups[0]?.querySelector('.model-choice.model-default'),allowedInSecond:!!groups[1]?.querySelector('.model-choice[data-model="assigned-model-one"]'),personalInThird:!!groups[2]?.querySelector('.model-choice.model-personal')}})()`);
    check(groupedPicker.count === 3 && groupedPicker.labels.join('|') === 'ACCOUNT DEFAULT|MODELS ALLOWED FOR YOUR ACCOUNT|PERSONAL PROVIDER' && groupedPicker.defaultInFirst && groupedPicker.allowedInSecond && groupedPicker.personalInThird, `The model picker groups account default, allowed models and personal provider choices (${JSON.stringify(groupedPicker)})`);
    check(await modelEvaluate(`(()=>{const search=document.getElementById('modelSearch'),options=document.getElementById('modelOptions'),box=document.querySelector('.model-picker-box');return !!search&&!!box&&getComputedStyle(box).maxHeight!=='none'&&getComputedStyle(options).overflowY==='auto'&&getComputedStyle(options).maxHeight!=='none'})()`), 'The model picker offers search and a bounded, scrollable list');
    await modelEvaluate(`document.querySelector('.model-choice.model-default').click()`);
    await modelWait(`document.getElementById('modelPill').textContent==='assigned-model-one'`);
    check(true, 'Regular users can switch back to their account default model');
    await modelEvaluate(`document.getElementById('userMenuBtn').click();document.getElementById('menuPersonalModelBtn').click()`);
    await modelWait(`document.getElementById('personalModelModal').open`);
    await modelEvaluate(`document.getElementById('personalApiMode').value='anthropic';document.getElementById('personalApiMode').dispatchEvent(new Event('change'));document.getElementById('personalBaseUrl').value='http://127.0.0.1:${upstream.address().port}/v1';document.getElementById('personalApiKey').value='browser-secret';document.getElementById('personalLoadModels').click()`);
    await modelWait(`Array.from(document.getElementById('personalModelChoices').options).some(option=>option.value==='browser-personal-model')`);
    await modelEvaluate(`document.getElementById('personalModelChoices').value='browser-personal-model';document.getElementById('personalModelChoices').dispatchEvent(new Event('change'));document.getElementById('personalTestModel').click()`);
    await modelWait(`document.getElementById('personalModelStatus').textContent.includes('Connected to browser-personal-model: Anthropic browser fixture')`);
    check(true, 'Personal API type selects the native model discovery and connection test endpoints');
    await modelEvaluate(`document.getElementById('personalModelForm').requestSubmit()`);
    await modelWait(`!document.getElementById('personalModelModal').open&&document.getElementById('modelPill').textContent==='browser-personal-model'`);
    check(true, 'Regular users can save and select a personal provider and model');
    const adminApiStatus = await modelEvaluate(`fetch('/api/admin/settings').then(response=>response.status)`);
    check(adminApiStatus === 403, 'Personal model settings do not grant access to protected admin APIs');
    await send('Target.disposeBrowserContext', { browserContextId });
  } catch (error) {
    await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    throw error;
  }

  const uploadContextId = (await send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId;
  let uploadTargetId;
  try {
    const { targetId: upTarget } = await send('Target.createTarget', { url: 'about:blank', browserContextId: uploadContextId });
    uploadTargetId = upTarget;
    const { sessionId: upSession } = await send('Target.attachToTarget', { targetId: upTarget, flatten: true });
    const upTab = (method, params = {}) => send(method, params, upSession);
    const upEval = async expression => {
      const value = await upTab('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
      return value.result?.value;
    };
    const upWait = expression => upEval(`new Promise((resolve,reject) => { const check=()=>{if(${expression}){observer.disconnect();clearTimeout(timer);resolve(true)}}; const observer=new MutationObserver(check); const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Timed out waiting for upload UI: '+${JSON.stringify(expression)}))},30000); observer.observe(document,{subtree:true,childList:true,attributes:true});check()})`);
    await upTab('Runtime.enable'); await upTab('Network.enable'); await upTab('Page.enable');
    await upTab('Network.setCookie', { name: 'reva_session', value: token, url: base });
    await upTab('Network.setCookie', { name: 'reva_csrf', value: 'browser-test-csrf', url: base });
    await upTab('Page.navigate', { url: base });
    await upWait(`document.getElementById('uploadView')?.classList.contains('hidden')===false`);
    await upEval(`window.__progressSeen=[];window.__progressTimer=setInterval(()=>{const p=document.getElementById('uploadProgress');if(p)window.__progressSeen.push([p.getAttribute('aria-valuenow'),getComputedStyle(document.getElementById('uploadStatus')).display!=='none'])},50)`);
    const uploadFile = path.join(work, 'progress.bin');
    fs.writeFileSync(uploadFile, Buffer.alloc(4096, 7));
    const { root } = await upTab('DOM.getDocument', { depth: 1 });
    const { nodeId } = await upTab('DOM.querySelector', { nodeId: root.nodeId, selector: '#fileInput' });
    await upTab('DOM.setFileInputFiles', { files: [uploadFile], nodeId });
    await upWait(`!document.getElementById('workbenchView').classList.contains('hidden')`);
    const workspaceOpenAnim = await upEval(`(() => {const view=document.getElementById('workbenchView');const chat=document.querySelector('#workbenchView > div > section');const side=document.getElementById('fileSidebar');return{opening:view.classList.contains('is-opening'),chat:getComputedStyle(chat).animationName,side:getComputedStyle(side).animationName}})()`);
    check(workspaceOpenAnim.opening && workspaceOpenAnim.chat === 'workspaceChatIn' && workspaceOpenAnim.side === 'workspaceSideIn', 'Opening a workspace animates the chat column and files panel in');
    const seen = await upEval(`(() => {clearInterval(window.__progressTimer);return window.__progressSeen})()`);
    check(seen.some(([value, visible]) => visible && value === '100'), 'Upload shows a visible 100% progress bar before the sandbox is ready');
    const extra = [...sessions.values()].find(s => s.filename === 'progress.bin' && s.ownerId === user.id);
    if (extra) await removeSandbox(extra.container);
  } catch (error) {
    const extra = [...sessions.values()].find(s => s.filename === 'progress.bin' && s.ownerId === user.id);
    if (extra) await removeSandbox(extra.container).catch(() => {});
    throw error;
  } finally {
    await send('Target.disposeBrowserContext', { browserContextId: uploadContextId }).catch(() => {});
  }

  await evaluate(`document.getElementById('userMenuBtn').click()`);
  const movedVersion = await evaluate(`(()=>{const version=document.getElementById('sidebarVersion');const usage=document.getElementById('sessionUsage');return{menuVersion:!!document.querySelector('#userMenu .menu-version'),text:version?.textContent.trim(),afterUsage:!!version&&!!usage&&version.previousElementSibling===usage,border:version?getComputedStyle(version).borderTopWidth:''}})()`);
  check(!movedVersion.menuVersion && movedVersion.text === 'v1.2.1' && movedVersion.afterUsage && movedVersion.border === '1px', `The version moved from the profile menu into a separated sidebar footer below the usage block (${JSON.stringify(movedVersion)})`);
  const adminMenu = await evaluate(`({adminVisible:!document.getElementById('menuAdminBtn').classList.contains('hidden'),adminLabel:document.getElementById('menuAdminBtn').textContent.trim(),legacy:!!document.getElementById('settingsModal')})`);
  check(adminMenu.adminVisible && adminMenu.adminLabel === 'Admin panel' && !adminMenu.legacy, 'The profile menu exposes a single full admin panel entry');
  await evaluate(`document.getElementById('menuAdminBtn').click()`);
  await wait(`document.getElementById('adminModal').open && !document.getElementById('adminUsersPanel').classList.contains('hidden')`);
  await evaluate(`document.querySelector('.admin-tab[data-tab="models"]').click()`);
  await wait(`!document.getElementById('adminModelsPanel').classList.contains('hidden') && document.querySelector('.ai-provider-card .ai-model-row')`);
  check(await evaluate(`(()=>{const d=document.getElementById('adminModal').getBoundingClientRect();return d.width>=innerWidth-1&&d.height>=innerHeight-1&&!!document.querySelector('.admin-nav .admin-tab[data-tab="users"]')})()`), 'Administration opens as a full-screen page with section navigation');
  check(await evaluate(`document.querySelector('.admin-tab[data-tab="models"]').classList.contains('active') && document.querySelectorAll('.ai-provider-card').length >= 2 && document.getElementById('adminModelsPanel').textContent.includes('primary') && document.getElementById('adminModelsPanel').textContent.includes('responses-browser-fixture')`), 'AI models menu opens the unified provider and model manager directly');
  check(await evaluate(`(()=>{const cards=[...document.querySelectorAll('.ai-provider-card')];const active=cards.find(card=>card.classList.contains('is-active'));const other=cards.find(card=>card!==active);return active?.querySelector('.ai-provider-toggle')?.getAttribute('aria-expanded')==='true'&&!active.querySelector('.ai-provider-body').hasAttribute('inert')&&other?.querySelector('.ai-provider-toggle')?.getAttribute('aria-expanded')==='false'&&other.querySelector('.ai-provider-body').hasAttribute('inert')&&other.querySelector('.ai-provider-body-inner').getBoundingClientRect().height<1})()`), 'Each provider is its own card; the active provider starts open and the others stay collapsed');
  await evaluate(`document.getElementById('openAddAiBtn').click()`);
  await wait(`document.getElementById('aiServerModal').open`);
  const apiTypes = await evaluate(`Array.from(document.getElementById('aiApiMode').options).map(option => option.value)`);
  check(['chat', 'responses', 'anthropic', 'gemini', 'ollama', 'azure-chat', 'azure-responses'].every(type => apiTypes.includes(type)), 'AI provider dialog offers the supported API types');
  await evaluate(`document.getElementById('aiServerCancel').click()`);
  await evaluate(`(() => {const card=[...document.querySelectorAll('.ai-provider-card')].find(card=>card.textContent.includes('UI Responses provider'));card.querySelector('.ai-provider-toggle').click()})()`);
  await wait(`(() => {const card=[...document.querySelectorAll('.ai-provider-card')].find(card=>card.textContent.includes('UI Responses provider'));return card?.classList.contains('is-open') && !card.querySelector('.ai-provider-body').hasAttribute('inert')})()`);
  check(await evaluate(`(()=>{const card=[...document.querySelectorAll('.ai-provider-card')].find(card=>card.textContent.includes('UI Responses provider'));const row=card.querySelector('.ai-model-row');return card.querySelector('.ai-provider-toggle').getAttribute('aria-expanded')==='true'&&!!row&&row.getBoundingClientRect().height>0})()`), 'Clicking a provider card expands it to reveal its models and actions');
  await evaluate(`(() => {const card=[...document.querySelectorAll('.ai-provider-card')].find(card=>card.textContent.includes('UI Responses provider'));card.querySelector('.ai-test').click()})()`);
  await wait(`document.getElementById('toast').textContent.includes('connected to responses-browser-fixture')`);
  check(true, 'Admin can test a Responses provider model directly from its provider card');
  await evaluate(`document.getElementById('adminCloseBtn').click()`);
  await evaluate(`document.getElementById('chatInput').value='Use this model';document.getElementById('chatInput').dispatchEvent(new Event('input'));document.getElementById('chatModelBtn').click()`);
  await wait(`document.querySelector('.model-choice[data-model="primary"]')&&document.querySelector('.model-choice[data-model="responses-browser-fixture"]')`);
  await evaluate(`document.querySelector('.model-choice[data-model="responses-browser-fixture"]').click()`);
  await wait(`document.getElementById('modelPill').textContent==='responses-browser-fixture'`);
  check(await evaluate(`document.getElementById('chatModelLabel').textContent==='responses-browser-fixture'&&document.getElementById('chatModelBtn').getAttribute('aria-label').includes('responses-browser-fixture')&&document.getElementById('chatInput').value==='Use this model'`), 'Selecting a model from the composer updates both pickers and preserves the draft');
  await evaluate(`document.getElementById('chatInput').value='';document.getElementById('chatInput').dispatchEvent(new Event('input'))`);
  await evaluate(`document.getElementById('userMenuBtn').click();document.getElementById('menuAdminBtn').click()`);
  await wait(`document.getElementById('adminModal').open && !document.getElementById('adminUsersPanel').classList.contains('hidden')`);
  await evaluate(`document.querySelector('.admin-tab[data-tab="models"]').click()`);
  await wait(`!document.getElementById('adminModelsPanel').classList.contains('hidden')`);
  await evaluate(`document.getElementById('openAddModelBtn').click()`);
  await wait(`document.getElementById('modelStorageModal').open`);
  await evaluate(`document.getElementById('storageModel').value='browser-stored-model';document.getElementById('storageName').value='Browser stored';document.getElementById('storageServer').value=document.getElementById('storageServer').options[0].value;document.getElementById('modelStorageForm').requestSubmit()`);
  await wait(`[...document.querySelectorAll('.ai-model-row')].some(row=>row.textContent.includes('browser-stored-model'))`);
  check(true, 'Admin can add a model under a provider from the unified AI models panel');
  await evaluate(`(() => {const row=[...document.querySelectorAll('.ai-model-row')].find(row=>row.textContent.includes('browser-stored-model'));row.querySelector('.model-edit').click()})()`);
  await wait(`document.getElementById('modelStorageModal').open && document.getElementById('storageModel').value==='browser-stored-model'`);
  await evaluate(`document.getElementById('storageName').value='Browser renamed';document.getElementById('modelStorageForm').requestSubmit()`);
  await wait(`document.getElementById('adminModelsPanel').textContent.includes('Browser renamed')`);
  check(true, 'Admin can edit a model inline in the unified AI models panel');
  await evaluate(`window.confirm=()=>true`);
  await evaluate(`(() => {const row=[...document.querySelectorAll('.ai-model-row')].find(row=>row.textContent.includes('browser-stored-model'));row.querySelector('.model-delete').click()})()`);
  await wait(`!document.getElementById('adminModelsPanel').textContent.includes('browser-stored-model')`);
  check(true, 'Admin can delete a model from the unified AI models panel');
  await evaluate(`document.getElementById('openAddAiBtn').click()`);
  await wait(`document.getElementById('aiServerModal').open`);
  await evaluate(`(() => {
    document.getElementById('aiName').value='Browser detected provider';
    document.getElementById('aiProvider').value='anthropic';
    document.getElementById('aiApiMode').value='anthropic';
    document.getElementById('aiApiMode').dispatchEvent(new Event('change'));
    document.getElementById('aiBaseUrl').value='http://127.0.0.1:${upstream.address().port}/v1';
    document.getElementById('aiApiKey').value='browser-secret';
    document.getElementById('aiDetectModelsBtn').click();
  })()`);
  await wait(`document.getElementById('aiModels').value.includes('browser-personal-model') && document.getElementById('aiDetectStatus').textContent.includes('Detected 1 model')`);
  check(await evaluate(`document.getElementById('aiDetectStatus').textContent.includes('added 1 new') && document.getElementById('aiDefaultModel').value==='browser-personal-model'`), 'Provider dialog can detect models automatically from the configured endpoint');
  await evaluate(`document.getElementById('aiServerForm').requestSubmit()`);
  await wait(`!document.getElementById('aiServerModal').open && [...document.querySelectorAll('.ai-provider-card')].some(card=>card.textContent.includes('Browser detected provider') && card.textContent.includes('browser-personal-model'))`);
  check(await evaluate(`(() => {const card=[...document.querySelectorAll('.ai-provider-card')].find(card=>card.textContent.includes('Browser detected provider'));return card?.classList.contains('is-open') && card.querySelector('.ai-provider-toggle').getAttribute('aria-expanded')==='true' && card.querySelector('.ai-model-row')?.textContent.includes('browser-personal-model')})()`), 'Detected models are saved and shown under their provider card, which opens automatically');
  await evaluate(`(() => {const card=[...document.querySelectorAll('.ai-provider-card')].find(card=>card.textContent.includes('Browser detected provider'));card.querySelector('.ai-detect').click()})()`);
  await wait(`(() => {const card=[...document.querySelectorAll('.ai-provider-card')].find(card=>card.textContent.includes('Browser detected provider'));return card?.querySelector('.ai-provider-message')?.textContent.includes('Detected 1 model')})()`);
  check(true, 'Provider card can re-detect models without duplicating them');
  await evaluate(`document.querySelector('.admin-tab[data-tab="skills"]').click()`);
  await wait(`!document.getElementById('adminSkillsPanel').classList.contains('hidden') && document.querySelectorAll('#adminSkillsList tr').length >= 5`);
  check(await evaluate(`!!document.getElementById('skillSearch') && !!document.getElementById('openAddSkillBtn') && !!document.querySelector('#adminSkillsPanel table thead')`), 'Skills tab shows a searchable table with add, edit, delete and enable controls');
  await evaluate(`document.getElementById('skillSearch').value='patch-diff';document.getElementById('skillSearch').dispatchEvent(new Event('input'))`);
  await wait(`document.querySelectorAll('#adminSkillsList tr').length === 1 && document.querySelector('#adminSkillsList tr').textContent.includes('Patch-Diff')`);
  check(true, 'Searching the skills table filters it to matching skills');
  await evaluate(`document.getElementById('skillSearch').value='no such skill';document.getElementById('skillSearch').dispatchEvent(new Event('input'))`);
  await wait(`document.getElementById('adminSkillsEmpty').textContent.includes('No skills match')`);
  check(true, 'An unmatched skills search shows a clear empty state');
  await evaluate(`document.getElementById('skillSearch').value='';document.getElementById('skillSearch').dispatchEvent(new Event('input'))`);
  await wait(`document.querySelectorAll('#adminSkillsList tr').length >= 5`);
  await evaluate(`document.getElementById('openAddSkillBtn').click()`);
  await wait(`document.getElementById('skillModal').open && document.querySelectorAll('#skillAgentChecks input').length === 3`);
  const presetPicker = await evaluate(`(()=>{const select=document.getElementById('skillPresets');return{tag:select.tagName,groups:[...select.querySelectorAll('optgroup')].map(group=>group.label),options:select.querySelectorAll('option').length}})()`);
  check(presetPicker.tag==='SELECT'&&presetPicker.groups.includes('Starter skills (seeded)')&&presetPicker.groups.includes('Firmware & embedded')&&presetPicker.options>=13, `Quick add groups starter and field presets in a compact picker (${JSON.stringify(presetPicker)})`);
  await evaluate(`(() => { const select=document.getElementById('skillPresets'); select.value='firmware-embedded'; select.dispatchEvent(new Event('change')); })()`);
  await wait(`document.getElementById('skillName').value === 'Firmware-Analysis' && document.getElementById('skillInstructions').value.includes('analyze_firmware')`);
  check(await evaluate(`document.getElementById('skillPresets').value === '' && [...document.querySelectorAll('#skillAgentChecks input')].filter(input => input.checked).map(input => input.value).join(',') === 'chat'`), 'Choosing a Quick add preset fills the form, resets the picker and keeps review before saving');
  await evaluate(`(() => {
    document.getElementById('skillName').value = 'Browser-Firmware';
    document.getElementById('skillDescription').value = 'Check bootloader images first';
    for (const input of document.querySelectorAll('#skillAgentChecks input')) input.checked = ['chat', 'inspector'].includes(input.value);
    document.getElementById('skillInstructions').value = 'Inspect firmware headers before unpacking.';
    document.getElementById('adminSkillForm').requestSubmit();
  })()`);
  await wait(`!document.getElementById('skillModal').open && [...document.querySelectorAll('#adminSkillsList tr')].some(row => row.textContent.includes('Browser-Firmware'))`);
  check(getSkills().some(skill => skill.name === 'Browser-Firmware' && skill.agents.includes('chat') && skill.agents.includes('inspector') && skill.enabled), 'Admin can add a skill and assign it to multiple agents from the Skills table');
  await evaluate(`(() => { const row = [...document.querySelectorAll('#adminSkillsList tr')].find(row => row.textContent.includes('Browser-Firmware')); row.querySelector('.skill-edit').click(); })()`);
  await wait(`document.getElementById('skillModal').open && document.getElementById('skillSubmitBtn').textContent === 'Save changes' && document.getElementById('skillName').value === 'Browser-Firmware'`);
  await evaluate(`document.getElementById('skillName').value = 'Browser-Firmware-v2'; document.getElementById('skillInstructions').value = 'Updated browser instructions'; document.getElementById('adminSkillForm').requestSubmit()`);
  await wait(`!document.getElementById('skillModal').open && [...document.querySelectorAll('#adminSkillsList tr')].some(row => row.textContent.includes('Browser-Firmware-v2'))`);
  check(getSkills().some(skill => skill.name === 'Browser-Firmware-v2' && skill.instructions === 'Updated browser instructions'), 'Admin can edit a skill from the Skills table');
  await evaluate(`(() => { const row = [...document.querySelectorAll('#adminSkillsList tr')].find(row => row.textContent.includes('Browser-Firmware-v2')); row.querySelector('.skill-toggle').click(); })()`);
  await wait(`(() => { const row = [...document.querySelectorAll('#adminSkillsList tr')].find(row => row.textContent.includes('Browser-Firmware-v2')); return row?.textContent.includes('Disabled'); })()`);
  check(getSkills().find(skill => skill.name === 'Browser-Firmware-v2')?.enabled === false, 'Admin can disable a skill in the Skills table');
  await evaluate(`window.confirm = () => true`);
  await evaluate(`(() => { const row = [...document.querySelectorAll('#adminSkillsList tr')].find(row => row.textContent.includes('Browser-Firmware-v2')); row.querySelector('.skill-delete').click(); })()`);
  await wait(`![...document.querySelectorAll('#adminSkillsList tr')].some(row => row.textContent.includes('Browser-Firmware-v2'))`);
  check(!getSkills().some(skill => skill.name === 'Browser-Firmware-v2'), 'Admin can delete a skill from the Skills table');
  await evaluate(`document.getElementById('toast').classList.add('hidden')`);
  const skillsShot = await tab('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(output, 'reva-admin-skills.png'), Buffer.from(skillsShot.data, 'base64'));
  const adminMobile = await evaluate(`(()=>{const nav=document.querySelector('#adminModal .admin-nav').getBoundingClientRect(),header=document.querySelector('#adminModal .admin-header').getBoundingClientRect(),closeBtn=document.getElementById('adminCloseBtn').getBoundingClientRect(),content=document.getElementById('adminContent').getBoundingClientRect(),activeTab=document.querySelector('#adminModal .admin-nav .admin-tab.active').getBoundingClientRect(),wrap=document.querySelector('#adminSkillsPanel .border.rounded-lg');return{viewport:innerWidth,navBelowHeader:nav.top>=header.bottom-1,navAboveContent:nav.bottom<=content.top+1,navFits:nav.left>=-1&&nav.right<=innerWidth+1,tabVisible:activeTab.width>30&&activeTab.height>=32&&activeTab.right<=innerWidth+1,headerCompact:header.height<=110&&closeBtn.width>30&&closeBtn.height>=28&&closeBtn.right<=header.right+1&&closeBtn.top>=header.top-1&&closeBtn.bottom<=header.bottom+1,contentFits:content.right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth,tableWrapper:wrap?getComputedStyle(wrap).overflowX:'',tableScrollable:!!wrap&&wrap.scrollWidth>wrap.clientWidth}})()`);
  check(adminMobile.viewport<=767&&adminMobile.navBelowHeader&&adminMobile.navAboveContent&&adminMobile.navFits&&adminMobile.tabVisible&&adminMobile.headerCompact&&adminMobile.contentFits&&['auto','scroll'].includes(adminMobile.tableWrapper)&&adminMobile.tableScrollable, `The admin panel keeps a compact header, stacks horizontal tabs above the content and contains wide tables at ${adminMobile.viewport}px (${JSON.stringify(adminMobile)})`);
  await evaluate(`document.querySelector('.admin-tab[data-tab="users"]').click();document.getElementById('openAddUserBtn').click()`);
  await wait(`document.getElementById('addUserModal').open`);
  check(await evaluate(`document.getElementById('newMaxSandboxes').value==='0'&&document.querySelector('label[for="newMaxSandboxes"]')!==null`), 'Create-user dialog has a labeled online sandbox cap with unlimited as the default');
  check(await evaluate(`document.querySelectorAll('#newAllowedList .model-policy-option').length >= 2 && document.getElementById('newAllowedList').textContent.includes('primary')`), 'Create-user dialog lists already added models for selection instead of a comma-separated field');
  await evaluate(`document.getElementById('newAllowedSearch').value='prim';document.getElementById('newAllowedSearch').dispatchEvent(new Event('input'))`);
  await wait(`document.querySelectorAll('#newAllowedList .model-policy-option').length>=1&&[...document.querySelectorAll('#newAllowedList .model-policy-option')].every(option=>option.textContent.toLowerCase().includes('prim'))`);
  check(true, 'Searching the allowed-models list filters it to matching models');
  await evaluate(`document.getElementById('newAllowedSearch').value='no such model';document.getElementById('newAllowedSearch').dispatchEvent(new Event('input'))`);
  await wait(`document.getElementById('newAllowedList').textContent.includes('No models match')`);
  check(true, 'An unmatched allowed-models search shows a clear empty state');
  check(await evaluate(`(()=>{const s=getComputedStyle(document.getElementById('newAllowedList'));return s.overflowY==='auto'&&(s.scrollbarWidth==='thin'||s.scrollbarColor!=='auto')})()`), 'Allowed-models list uses the app scrollbar styling');
  await evaluate(`document.getElementById('newAllowedSearch').value='';document.getElementById('newAllowedSearch').dispatchEvent(new Event('input'))`);
  await wait(`document.querySelectorAll('#newAllowedList .model-policy-option').length>=2`);
  await evaluate(`document.getElementById('newPolicyMode').value='inherit';document.querySelector('#newAllowedList input').click()`);
  check(await evaluate(`document.getElementById('newPolicyMode').value==='allowed'&&document.querySelectorAll('#newAllowedList input:checked').length===1`), 'Checking an allowed model with an inherit policy switches the mode to allowed');
  await evaluate(`document.querySelector('#newAllowedList input:checked').click()`);
  check(await evaluate(`document.getElementById('newPolicyMode').value==='inherit'&&document.querySelectorAll('#newAllowedList input:checked').length===0`), 'Unchecking the last auto-selected model reverts the policy mode to inherit');
  await evaluate(`document.getElementById('newPolicyMode').value='allowed';document.getElementById('addUserForm').requestSubmit()`);
  await wait(`document.getElementById('addUserError').textContent.includes('at least one allowed model')`);
  check(await evaluate(`document.getElementById('addUserModal').open&&document.activeElement===document.getElementById('newAllowedSearch')`), 'Allowed policy without a model is blocked and focuses the model search with an announced error');
  await evaluate(`(() => {document.getElementById('newUsername').value='browser-quota-user';document.getElementById('newPassword').value='browser-quota-password';document.getElementById('newMaxSandboxes').value='2';document.getElementById('newPolicyMode').value='allowed';for(const input of document.querySelectorAll('#newAllowedList input'))if(input.value==='primary'&&!input.checked)input.click();document.getElementById('addUserForm').requestSubmit()})()`);
  await wait(`!document.getElementById('addUserModal').open&&[...document.querySelectorAll('#usersBody tr')].some(row=>row.textContent.includes('browser-quota-user'))`);
  check(listUsers().find(u=>u.username==='browser-quota-user')?.maxSandboxes === 2, 'Admin can create a user with a persisted online sandbox cap');
  check((() => {const p=listUsers().find(u=>u.username==='browser-quota-user')?.policy;return p?.mode==='allowed'&&p.allowedModels.join(',')==='primary'})(), 'Admin can allow a model by selecting it from the added-models list');
  await evaluate(`(() => {const row=[...document.querySelectorAll('#usersBody tr')].find(row=>row.textContent.includes('browser-quota-user'));row.querySelector('.user-edit').click()})()`);
  await wait(`document.getElementById('editUserModal').open&&document.getElementById('editMaxSandboxes').value==='2'`);
  check(await evaluate(`[...document.querySelectorAll('#editAllowedList input')].some(input=>input.value==='primary'&&input.checked)`), 'Editing a user pre-selects their saved allowed models');
  await evaluate(`(() => {document.getElementById('editMaxSandboxes').value='3';for(const input of document.querySelectorAll('#editAllowedList input')){const should=input.value==='responses-browser-fixture';if(input.checked!==should)input.click();}document.getElementById('editUserForm').requestSubmit()})()`);
  await wait(`!document.getElementById('editUserModal').open&&[...document.querySelectorAll('#usersBody tr')].some(row=>row.textContent.includes('browser-quota-user')&&row.children[4].textContent.trim()==='3')`);
  check(listUsers().find(u=>u.username==='browser-quota-user')?.maxSandboxes === 3, 'Editing the online cap updates storage and the admin users table');
  check((() => {const p=listUsers().find(u=>u.username==='browser-quota-user')?.policy;return p?.mode==='allowed'&&p.allowedModels.join(',')==='responses-browser-fixture'})(), 'Editing a user updates allowed models from the selected list');
  await evaluate(`document.getElementById('adminCloseBtn').click()`);

  await evaluate(`document.getElementById('userMenuBtn').click();document.getElementById('menuApiTokensBtn').click()`);
  await wait(`document.getElementById('apiTokensModal').open`);
  await evaluate(`document.getElementById('apiTokenName').value='Browser integration';document.getElementById('apiTokenDays').value='7';document.getElementById('apiTokenForm').requestSubmit()`);
  await wait(`document.getElementById('apiTokenValue').value.startsWith('reva_')&&document.getElementById('apiTokenList').textContent.includes('Browser integration')`);
  const browserApiToken = await evaluate(`document.getElementById('apiTokenValue').value`);
  check((await fetch(base+'/api/auth/me',{headers:{Authorization:'Bearer '+browserApiToken}})).ok, 'API access creates a token that authenticates a remote request without cookies');
  check((await fetch(base+'/api/docs',{headers:{Authorization:'Bearer '+browserApiToken}})).ok, 'API documentation is available in the deployed app route');
  await evaluate(`document.getElementById('apiTokensClose').click()`);
  await wait(`document.getElementById('apiTokenValue').value===''`);
  check(await evaluate(`document.getElementById('apiTokenValue').value===''`), 'Closing API access clears the one-time token from the input');
  await evaluate(`document.getElementById('userMenuBtn').click();document.getElementById('menuApiTokensBtn').click()`);
  await wait(`document.getElementById('apiTokensModal').open&&document.getElementById('apiTokenList').textContent.includes('Browser integration')`);
  check(await evaluate(`document.getElementById('apiTokenValue').value===''&&document.getElementById('apiTokenSecret').classList.contains('hidden')`), 'Reopening API access lists metadata without revealing the token');
  await evaluate(`document.querySelector('#apiTokenList button').click()`);
  await wait(`document.getElementById('apiTokenList').textContent.includes('No API tokens')`);
  check((await fetch(base+'/api/auth/me',{headers:{Authorization:'Bearer '+browserApiToken}})).status===401, 'Revoking a token in the UI immediately rejects remote authentication');
  await evaluate(`document.getElementById('apiTokensClose').click()`);

  await evaluate(`document.getElementById('modelPill').click()`);
  await wait(`document.querySelector('.model-choice[data-model="responses-browser-fixture"]')`);
  await evaluate(`document.querySelector('.model-choice[data-model="responses-browser-fixture"]').click()`);
  await wait(`document.getElementById('modelPill').textContent==='responses-browser-fixture'`);
  await evaluate(`document.getElementById('chatInput').value='Ask after changing model';document.getElementById('chatForm').requestSubmit()`);
  await wait(`document.getElementById('chatMessages').textContent.includes('Responses browser fixture')&&!document.querySelector('#chatSendBtn[data-mode="stop"]')`);
  check(await evaluate(`(() => {const divider=document.querySelector('.model-divider');return !!divider&&divider.querySelector('span')?.textContent==='responses-browser-fixture'&&getComputedStyle(divider).display==='flex'})()`), 'A model change is shown as a centered divider in the chat');
  check(await evaluate(`document.querySelector('.msg-edit[data-idx="0"]') !== null`), 'Previous user messages expose an edit action');
  await evaluate(`document.querySelector('.msg-edit[data-idx="0"]').click()`);
  await wait(`document.querySelector('.msg-body textarea')`);
  await evaluate(`document.querySelector('.msg-body textarea').value='Edited first question';document.querySelector('.msg-save').click()`);
  await wait(`document.getElementById('chatMessages').textContent.includes('Edited first question')&&!document.querySelector('#chatSendBtn[data-mode="stop"]')`);
  check(await evaluate(`document.getElementById('chatMessages').textContent.includes('Edited first question')&&!document.getElementById('chatMessages').textContent.includes('Ask after changing model')`), 'Editing a previous question regenerates the conversation from that point');

  const activeSession = sessions.get(id);
  await tab('Emulation.setEmulatedMedia', { features: [] });
  activeSession.mcp.close();
  activeSession.mcp = null;
  execFileSync('docker', ['rm', '-f', container.sandbox, container.mcp], { stdio: 'ignore' });
  execFileSync('docker', ['volume', 'rm', '-f', container.volume], { stdio: 'ignore' });
  await evaluate(`window.__launchFetch=window.fetch;window.__resumeCount=0;window.fetch=async(input,init)=>{if(String(input)==='/api/sessions/${id}/resume'){window.__resumeCount++;await new Promise(resolve=>window.__releaseResume=resolve);const response=await window.__launchFetch(input,init);window.__resumePayload={ok:response.ok,data:await response.clone().json()};return response}return window.__launchFetch(input,init)};document.querySelector('.session-row[data-id="${id}"] .session-open').click()`);
  await wait(`window.__releaseResume&&document.querySelector('.session-row[data-id="${id}"] .session-open[aria-busy="true"]')`);
  check(await evaluate(`(()=>{const row=document.querySelector('.session-row[data-id="${id}"]');return row.querySelector('.session-open').getAttribute('aria-disabled')==='true'&&row.querySelector('[role="status"]').textContent==='Starting sandbox…'&&getComputedStyle(row.querySelector('.session-launch-spinner')).animationName==='spin'})()`), 'Launching from the saved-analysis menu shows a spinner, busy state and persistent starting text');
  await evaluate(`document.querySelector('.session-row[data-id="${id}"]').click();document.querySelector('.session-row[data-id="${id}"] .session-open').click()`);
  check(await evaluate(`window.__resumeCount===1`), 'Repeated menu clicks cannot launch the same sandbox twice');
  for (const theme of ['dark', 'light']) {
    for (const width of [1440, 390]) {
      await tab('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 600 });
      await evaluate(`document.documentElement.classList.toggle('light',${theme === 'light'});document.documentElement.classList.toggle('dark',${theme === 'dark'});if(innerWidth<600&&!document.getElementById('sessionSidebar').classList.contains('sidebar-open'))document.getElementById('sidebarToggleBtn').click()`);
      await evaluate(`new Promise(resolve=>setTimeout(resolve,350))`);
      const launchLayout = await evaluate(`(()=>{const row=document.querySelector('.session-row[data-id="${id}"]'),r=row.getBoundingClientRect(),style=getComputedStyle(row.querySelector('.session-launch-spinner'));return{left:r.left,right:r.right,viewport:innerWidth,width:style.width,height:style.height,gap:style.borderRightColor,stroke:style.borderTopColor,color:style.color,overflow:row.scrollWidth-row.clientWidth,footerPresent:document.getElementById('filePanel').textContent.includes('removes the file from the sandbox')}})()`);
      const screenshot = await tab('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(output, `reva-sandbox-launch-${theme}-${width}.png`), Buffer.from(screenshot.data, 'base64'));
      check(launchLayout.left>=0&&launchLayout.right<=launchLayout.viewport&&launchLayout.width==='10px'&&launchLayout.height==='10px'&&launchLayout.gap==='rgba(0, 0, 0, 0)'&&launchLayout.stroke===launchLayout.color&&launchLayout.overflow<=1&&!launchLayout.footerPresent, `Sandbox loading and the clean file bar fit ${theme} mode at ${width}px (${JSON.stringify(launchLayout)})`);
    }
  }
  await tab('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  check(await evaluate(`getComputedStyle(document.querySelector('.session-launch-spinner')).animationName==='none'&&document.querySelector('.session-open-status').textContent==='Starting sandbox…'`), 'Reduced motion stops the spinner animation while retaining loading text');
  await tab('Emulation.setEmulatedMedia', { features: [] });
  await tab('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate(`document.documentElement.classList.remove('light');document.documentElement.classList.add('dark');window.__releaseResume()`);
  await wait(`window.__resumePayload&&!document.querySelector('.session-open[aria-busy="true"]')`, 60000);
  const recoveryResult = await evaluate(`window.__resumePayload`);
  const recovered = recoveryResult.data;
  container = recovered.container || container;
  await evaluate(`window.fetch=window.__launchFetch;delete window.__launchFetch`);
  check(recoveryResult.ok && recovered.status?.running, 'Resume rebuilds deleted containers and file volume from the private app-data recovery copy');
  check(await evaluate(`(()=>{const row=document.querySelector('.session-row[data-id="${id}"]');return !row.querySelector('.session-open').hasAttribute('aria-disabled')&&!row.querySelector('.session-launch-spinner')&&row.querySelector('.session-open').getAttribute('aria-current')==='true'})()`), 'Successful launch clears the loading state and opens the selected analysis');
  check(recovered.files?.[0]?.relPath === 'fixture' && recovered.analysis?.filename === 'fixture', 'Recovered sandbox reopens the original uploaded file and regenerates initial analysis');
  check(recovered.filename === 'Renamed fixture', 'Recovery preserves the user-visible session title');
  const toolResponse = await fetch(`${base}/api/sessions/${id}/tool`, {
    method: 'POST',
    headers: { Cookie: `reva_session=${token}; reva_csrf=browser-test-csrf`, 'x-csrf-token': 'browser-test-csrf', 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool: 'leanrea_disasm', args: {} }),
  });
  const toolResult = await toolResponse.json();
  check(toolResponse.ok && toolResult.ok !== false && !/Permission denied/i.test(toolResult.text || ''), 'REA disassembler reads recovered input files without permission denials');
  check(Number((toolResult.text || '').match(/^\s*(\d+)\s+\//m)?.[1] || 0) > 10, 'Recovery disassembly dump contains real instructions');
  container = recovered.container;
  await evaluate(`document.getElementById('modelPill').click()`);
  await wait(`document.querySelector('.model-choice[data-model="primary"]')`);
  await evaluate(`document.querySelector('.model-choice[data-model="primary"]').click()`);
  await wait(`document.getElementById('modelPill').textContent==='primary'`);
  await evaluate(`window.__stopOriginalFetch=window.fetch;window.__stopRequests=[];window.__stopMode='none';window.fetch=async(input,init)=>{const url=String(input);const stop=/\\/jobs\\/[^/]+\\/stop$/.test(url);if(stop&&init){const count=window.__stopRequests.filter(r=>r.stop).length;if(window.__stopMode==='persistent'||(window.__stopMode==='stale'&&count===0))init={...init,headers:{...init.headers,'x-csrf-token':'stale-token'}}}const response=await window.__stopOriginalFetch(input,init);if(stop||url==='/api/auth/csrf')window.__stopRequests.push({stop,status:response.status});return response}`);
  for (const csrfCase of ['missing', 'stale', 'persistent']) {
    mode = 'gate';
    release = null;
    await evaluate(`window.__stopRequests=[];window.__stopMode=${JSON.stringify(csrfCase)}`);
    await evaluate(`document.querySelector('.msg-regenerate').click()`);
    await wait(`document.querySelector('#chatSendBtn[data-mode="stop"]')&&document.querySelector('.pending-log')`);
    const cancelledId = sessions.get(id).activeJobId;
    const preservedAnswer = sessions.get(id).chatHistory.filter(m => m.role === 'assistant').at(-1)?.content;
    await evaluate(`document.getElementById('chatInput').value='Keep my next question as a draft'`);
    if (csrfCase === 'missing') await tab('Network.deleteCookies', { name: 'reva_csrf', url: base });
    await evaluate(`document.getElementById('chatSendBtn').click()`);
    if (csrfCase === 'persistent') {
      await wait(`window.__stopRequests.filter(r=>r.stop).length===2&&document.querySelector('#chatSendBtn[data-mode="stop"]:not([disabled])')`);
      const attempts = await evaluate(`window.__stopRequests`);
      check(attempts.filter(r=>r.stop&&r.status===403).length===2&&attempts.filter(r=>!r.stop).length===1, 'Persistent CSRF rejection retries Stop only once and leaves the button available');
      check(jobManager.get(sessions.get(id), cancelledId).status === 'running', 'Rejected Stop requests do not bypass server CSRF checks');
      await evaluate(`window.__stopMode='none';document.getElementById('chatSendBtn').click()`);
    }
    await wait(`!document.querySelector('#chatSendBtn[data-mode="stop"]')&&document.getElementById('notifList').textContent.includes('Analysis stopped')`);
    const stoppedJob = jobManager.get(sessions.get(id), cancelledId);
    check(stoppedJob?.status === 'cancelled', `Chat Stop cancels the actual job after ${csrfCase} CSRF recovery (${stoppedJob?.status}: ${stoppedJob?.error || ''})`);
    check(sessions.get(id).chatHistory.filter(m=>m.role==='assistant').at(-1)?.content===preservedAnswer, `Stopping regeneration preserves the previous answer (${csrfCase})`);
    check(await evaluate(`document.getElementById('chatSendBtn').dataset.mode==='send'&&!document.getElementById('chatSendBtn').disabled&&document.getElementById('chatInput').value==='Keep my next question as a draft'`), `Composer Stop restores the arrow and keeps the next draft (${csrfCase})`);
    if (csrfCase !== 'persistent') {
      const attempts = await evaluate(`window.__stopRequests`);
      check(attempts.filter(r=>r.stop).map(r=>r.status).join(',')==='403,200'&&attempts.filter(r=>!r.stop&&r.status===200).length===1, `Stop refreshes CSRF and retries the rejected request once (${csrfCase})`);
    }
    release?.();
  }
  mode = 'gate';
  release = null;
  await evaluate(`window.__stopMode='none';window.__stopRequests=[];window.__earlyFetch=window.fetch;window.fetch=async(input,init)=>{const response=await window.__earlyFetch(input,init);if(String(input).endsWith('/ask/async'))await new Promise(resolve=>{window.__releaseStart=resolve});return response};document.getElementById('chatInput').value='Cancel immediately after sending';document.getElementById('chatForm').requestSubmit();document.getElementById('chatSendBtn').click()`);
  await wait(`typeof window.__releaseStart==='function'`);
  const earlyId = sessions.get(id).activeJobId;
  check(await evaluate(`document.getElementById('chatSendBtn').dataset.mode==='stop'&&document.getElementById('chatSendBtn').disabled&&document.getElementById('chatSendBtn').getAttribute('aria-label')==='Stopping analysis…'&&window.__stopRequests.filter(r=>r.stop).length===0`), 'Clicking composer Stop immediately queues cancellation until the start response supplies a job ID');
  await evaluate(`window.__releaseStart()`);
  await wait(`document.getElementById('chatSendBtn').dataset.mode==='send'&&document.getElementById('notifList').textContent.includes('Analysis stopped')`);
  check(jobManager.get(sessions.get(id),earlyId).status==='cancelled', 'Early composer Stop cancels the real job once its ID arrives');
  check(await evaluate(`window.__stopRequests.filter(r=>r.stop&&r.status===200).length===1&&!document.getElementById('chatSendBtn').disabled`), 'Early Stop submits one cancellation and returns to the enabled arrow');
  release?.();
  mode = 'gate';
  release = null;
  await evaluate(`window.__offlineStop=true;window.__offlineStopCount=0;window.__offlineFetch=window.__stopOriginalFetch;window.fetch=async(input,init)=>{const url=String(input);if(/\\/jobs\\/[^/]+\\/stop$/.test(url)&&window.__offlineStop){window.__offlineStopCount++;document.body.dataset.offlineStopCount=String(window.__offlineStopCount);throw new TypeError('Failed to fetch')}const response=await window.__offlineFetch(input,init);if(url.endsWith('/ask/async'))document.body.dataset.askStarted='1';return response}`);
  await evaluate(`document.getElementById('chatInput').value='Stop while offline';document.getElementById('chatForm').requestSubmit()`);
  await wait(`document.querySelector('#chatSendBtn[data-mode="stop"]')&&document.querySelector('.pending-log')&&document.body.dataset.askStarted==='1'`);
  const offlineId = sessions.get(id).activeJobId;
  await evaluate(`document.getElementById('chatSendBtn').click()`);
  await wait(`window.__offlineStopCount>=2`);
  check(jobManager.get(sessions.get(id), offlineId).status === 'running', 'Offline Stop failures keep the server job running until connectivity returns');
  check(await evaluate(`document.getElementById('chatSendBtn').dataset.mode==='stop'&&document.getElementById('chatSendBtn').disabled&&document.getElementById('chatSendBtn').getAttribute('aria-label')==='Stopping analysis…'`), 'Offline Stop stays pending instead of clearing the button');
  await evaluate(`window.__offlineStop=false;window.dispatchEvent(new Event('online'))`);
  await wait(`!document.querySelector('#chatSendBtn[data-mode="stop"]')&&document.getElementById('notifList').textContent.includes('Analysis stopped')`);
  check(jobManager.get(sessions.get(id), offlineId).status === 'cancelled', 'Stop retries automatically when connectivity returns and cancels the job');
  await evaluate(`window.fetch=window.__stopOriginalFetch;delete window.__stopOriginalFetch`);
  mode = 'normal';
  const draftSessionId = randomUUID();
  sessions.set(draftSessionId, { ...sessions.get(id), id: draftSessionId, filename: 'Second draft fixture', chatHistory: [], jobs: [], activeJobId: null, busy: false });
  await evaluate(`document.getElementById('inspectBtn').click();document.querySelector('[data-view="hex"]').click()`);
  await wait(`document.getElementById('inspectSource').textContent.includes('Original bytes')`);
  await evaluate(`document.querySelector('.inspect-line-no').click();document.getElementById('inspectAsk').click()`);
  await evaluate(`document.getElementById('chatInput').value='Draft for the first chat';document.getElementById('chatInput').dispatchEvent(new Event('input'))`);
  await evaluate(`for (const key of Object.keys(localStorage)) if (/^reva_(bookmarks|workspace)_/.test(key)) localStorage.removeItem(key)`);
  await tab('Page.navigate', { url: base });
  await wait(`document.getElementById('chatInput')?.value==='Draft for the first chat'&&document.querySelector('.session-row[data-id="${draftSessionId}"]')`);
  check(true, 'A session draft survives a full page reload');
  await evaluate(`inspectBtn.click();inspectBookmarks.click()`);
  check(await evaluate(`inspectBookmarkList.textContent.includes('Read this later')&&!sessionRecap.hidden`), 'The account restores bookmarks after browser storage is cleared and offers a session summary');
  await evaluate(`inspectClose.click()`);
  check(await evaluate(`!document.getElementById('inspectAttachment').hidden&&document.getElementById('inspectAttachment').textContent.includes('file offset 0x0')`), 'Reloading restores the draft’s exact Inspector selection');
  await evaluate(`document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open').click()`);
  await wait(`document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open[aria-current="true"]')`);
  check(await evaluate(`document.getElementById('chatInput').value===''&&document.getElementById('inspectAttachment').hidden`), 'Opening another chat does not inherit the first draft or its selection');
  await evaluate(`document.getElementById('chatInput').value='Draft for the second chat';document.getElementById('chatInput').dispatchEvent(new Event('input'));document.querySelector('.session-row[data-id="${id}"] .session-open').click()`);
  await wait(`document.getElementById('chatInput').value==='Draft for the first chat'`);
  check(await evaluate(`!document.getElementById('inspectAttachment').hidden&&document.getElementById('inspectAttachment').textContent.includes('file offset 0x0')`), 'Returning to a chat restores its own unfinished draft and selection');
  await evaluate(`document.querySelector('#inspectAttachment button').click()`);
  await evaluate(`document.getElementById('chatForm').requestSubmit()`);
  await wait(`!document.querySelector('#chatSendBtn[data-mode="stop"]')&&Array.from(document.querySelectorAll('#chatMessages .msg-body')).some(n=>n.textContent==='Draft for the first chat')`);
  check(await evaluate(`document.getElementById('chatInput').value===''&&localStorage.getItem('reva_draft_${user.id}_${draftSessionId}')==='Draft for the second chat'`), 'Sending clears only the submitted chat draft and preserves another chat draft');
  await evaluate(`window.__failedLaunchFetch=window.fetch;window.fetch=async(input,init)=>{if(String(input)==='/api/sessions/${draftSessionId}'){const response=await window.__failedLaunchFetch(input,init);const data=await response.json();data.status={running:false};return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}})}if(String(input)==='/api/sessions/${draftSessionId}/resume')return new Response(JSON.stringify({error:'Sandbox launch fixture failed'}),{status:503,headers:{'Content-Type':'application/json'}});return window.__failedLaunchFetch(input,init)};document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open').click()`);
  await wait(`document.getElementById('toast').textContent.includes('Sandbox launch fixture failed')&&!document.querySelector('.session-open[aria-busy="true"]')`);
  check(await evaluate(`(()=>{const row=document.querySelector('.session-row[data-id="${draftSessionId}"]');return !row.querySelector('.session-open').hasAttribute('aria-disabled')&&!row.querySelector('.session-launch-spinner')&&document.querySelector('.session-row[data-id="${id}"] .session-open[aria-current="true"]')!==null})()`), 'Failed launch clears loading, shows the error and preserves the current chat');
  await evaluate(`window.fetch=window.__failedLaunchFetch;delete window.__failedLaunchFetch;document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open').click()`);
  await wait(`document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open[aria-current="true"]:not([aria-disabled="true"])')`);
  check(true, 'A sandbox can be opened again after a failed launch');
  const stoppedRailId = randomUUID();
  sessions.set(stoppedRailId, { ...sessions.get(id), id: stoppedRailId, filename: 'Stopped rail fixture', container: null, mcp: null, jobs: [], activeJobId: null, busy: false });
  sessions.get(draftSessionId).filename = 'Live <sample> & sandbox';
  await evaluate(`if(document.getElementById('sessionSidebar').classList.contains('is-collapsed'))document.getElementById('sidebarCollapseBtn').click();document.getElementById('sessionRetryBtn').click()`);
  await wait(`document.querySelector('.session-row[data-id="${stoppedRailId}"]')`);
  check(true, 'Expanding the sessions menu retains stopped saved analyses');
  await evaluate(`document.getElementById('sessionSearch').value='Stopped rail';document.getElementById('sessionSearch').dispatchEvent(new Event('input'));document.getElementById('sidebarCollapseBtn').click()`);
  await evaluate(`new Promise(resolve=>setTimeout(resolve,350))`);
  check(await evaluate(`(()=>{const sidebar=document.getElementById('sessionSidebar');return sidebar.getBoundingClientRect().width===56&&getComputedStyle(sidebar).display!=='none'&&document.querySelectorAll('#sessionList .session-row').length===2&&!document.querySelector('.session-row[data-id="${stoppedRailId}"]')&&getComputedStyle(document.getElementById('sessionSearch')).display==='none'&&getComputedStyle(document.querySelector('.session-delete')).display==='none'&&document.getElementById('sidebarCollapseBtn').getAttribute('aria-label')==='Expand sessions'})()`), 'Minimize keeps a visible 56px rail of running sandboxes and ignores the hidden search filter');
  const railTarget = await evaluate(`(()=>{const r=document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await tab('Input.dispatchMouseEvent', { type: 'mouseMoved', ...railTarget });
  await wait(`!document.getElementById('sessionTooltip').classList.contains('hidden')`);
  check(await evaluate(`(()=>{const tooltip=document.getElementById('sessionTooltip'),r=tooltip.getBoundingClientRect();return tooltip.textContent==='Live <sample> & sandbox'&&!tooltip.children.length&&r.left>=document.getElementById('sessionSidebar').getBoundingClientRect().right&&r.right<=innerWidth&&document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open').getAttribute('aria-describedby')==='sessionTooltip'})()`), 'Hovering a running sandbox reveals its full name safely outside the minimized rail');
  await tab('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 25 });
  await evaluate(`document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open').focus()`);
  check(await evaluate(`!document.getElementById('sessionTooltip').classList.contains('hidden')`), 'Keyboard focus reveals the same session-name tooltip');
  await tab('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await tab('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  check(await evaluate(`document.getElementById('sessionTooltip').classList.contains('hidden')&&document.activeElement===document.querySelector('.session-row[data-id="${draftSessionId}"] .session-open')`), 'Escape dismisses the tooltip while retaining keyboard focus');
  for (const theme of ['dark', 'light']) {
    for (const width of [1440, 390]) {
      await tab('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 600 });
      await evaluate(`document.documentElement.classList.toggle('light',${theme === 'light'});document.documentElement.classList.toggle('dark',${theme === 'dark'})`);
      await evaluate(`new Promise(resolve=>setTimeout(resolve,350))`);
      const railLayout = await evaluate(`(()=>{const rail=document.getElementById('sessionSidebar').getBoundingClientRect(),content=document.getElementById('contentArea').getBoundingClientRect();return{railWidth:rail.width,left:rail.left,contentLeft:content.left,viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,buttonsFit:[...document.querySelectorAll('#sessionList .session-open')].every(button=>{const r=button.getBoundingClientRect();return r.width>=40&&r.left>=rail.left&&r.right<=rail.right})}})()`);
      check(railLayout.railWidth===56&&railLayout.left===0&&railLayout.contentLeft>=56&&railLayout.scrollWidth<=railLayout.viewport&&railLayout.buttonsFit, `The minimized rail fits ${theme} mode at ${width}px (${JSON.stringify(railLayout)})`);
      const screenshot = await tab('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(output, `reva-session-rail-${theme}-${width}.png`), Buffer.from(screenshot.data, 'base64'));
    }
  }
  await tab('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  check(await evaluate(`getComputedStyle(document.getElementById('sessionSidebar')).transitionProperty==='none'`), 'The minimized rail respects reduced motion');
  await evaluate(`document.getElementById('sidebarToggleBtn').click();document.getElementById('sessionSearch').value='';document.getElementById('sessionSearch').dispatchEvent(new Event('input'))`);
  check(await evaluate(`document.querySelector('.session-row[data-id="${stoppedRailId}"]')&&document.getElementById('sidebarToggleBtn').getAttribute('aria-expanded')==='true'&&document.getElementById('contentArea').getBoundingClientRect().left===56`), 'Expanding on mobile overlays the menu and restores stopped sessions without squeezing chat');
  await evaluate(`document.querySelector('.session-row[data-id="${id}"] .session-open').click()`);
  await wait(`document.getElementById('sessionSidebar').classList.contains('is-collapsed')&&document.querySelector('.session-row[data-id="${id}"] .session-open[aria-current="true"]:not([aria-busy="true"])')`);
  check(await evaluate(`getComputedStyle(document.getElementById('sessionSidebar')).display!=='none'&&localStorage.getItem('reva_sidebar_collapsed')==='1'`), 'Choosing a session on mobile minimizes the menu and keeps the live rail visible');
  await tab('Page.navigate', { url: base });
  await wait(`document.getElementById('sessionSidebar')?.classList.contains('is-collapsed')&&document.querySelector('.session-row[data-id="${id}"] .session-open[aria-current="true"]:not([aria-busy="true"])')`);
  check(await evaluate(`!document.querySelector('.session-row[data-id="${stoppedRailId}"]')`), 'The minimized preference and live-only filter survive a page reload');
  sessions.get(draftSessionId).container = null;
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  await wait(`!document.querySelector('.session-row[data-id="${draftSessionId}"]')`);
  check(await evaluate(`!!document.querySelector('.session-row[data-id="${id}"]')`), 'Refreshing live status removes a stopped sandbox while retaining running ones');
  await evaluate(`document.getElementById('sidebarToggleBtn').click()`);
  check(await evaluate(`!!document.querySelector('.session-row[data-id="${draftSessionId}"]')&&!!document.querySelector('.session-row[data-id="${stoppedRailId}"]')`), 'Expanding restores sessions omitted from the minimized rail');
  check(report.errors.length===0, 'The session rail introduces no uncaught browser errors');
  sessions.delete(stoppedRailId);
  sessions.delete(draftSessionId);
  await evaluate(`document.getElementById('goalsPanel').open=true;document.getElementById('goalInput').value='Verify the first checklist result';document.getElementById('goalForm').requestSubmit()`);
  await wait(`document.querySelectorAll('.goal-row').length===2&&!document.getElementById('goalInput').disabled`);
  await evaluate(`document.getElementById('goalInput').value='Verify the second checklist result';document.getElementById('goalForm').requestSubmit()`);
  await wait(`document.querySelectorAll('.goal-row').length===3&&!document.getElementById('goalInput').disabled`);
  pauseGoalReview = true;
  await evaluate(`document.getElementById('runGoalsBtn').click()`);
  await wait(`document.querySelectorAll('.goal-label input')[1]?.checked&&!document.querySelectorAll('.goal-label input')[2]?.checked&&document.querySelector('#chatSendBtn[data-mode="stop"]')`);
  check(await evaluate(`document.getElementById('goalCount').textContent==='2/3'&&document.querySelectorAll('.goal-label input')[1].disabled&&document.querySelector('.pending-events').textContent.includes('Goal reached: Verify the first checklist result')`), 'REVA checks the first goal live while the next goal is still being verified');
  await wait(`document.querySelector('.pending-events').textContent.includes('next unfinished goal: Verify the second checklist result')`);
  check(sessions.get(id).goals[1].done&&!sessions.get(id).goals[2].done, 'Sequential checklist progress is stored before the full answer completes');
  // The public status reaches the page before the second review request necessarily arrives.
  await wait(`document.querySelectorAll('.pending-line').length>0`);
  pauseGoalReview = false;
  releaseGoalReview?.();
  await wait(`document.getElementById('goalCount').textContent==='3/3'&&!document.querySelector('#chatSendBtn[data-mode="stop"]')`);
  check(await evaluate(`[...document.querySelectorAll('.goal-label input')].every(input=>input.checked&&input.disabled)`), 'Only verified agent completion checks off every goal in sequence');
  // The recovery scenario above replaced the mock MCP with real REA. Select the
  // saved answer's code block so this round trip also covers restored sessions.
  await evaluate(`document.querySelector('.code-inspect').click();document.querySelector('.inspect-line-no').click();document.getElementById('inspectSummarize').click();document.getElementById('chatForm').requestSubmit()`);
  await wait(`!document.querySelector('#chatSendBtn[data-mode="stop"]')&&[...document.querySelectorAll('[data-chat-role="user"]')].at(-1)?.textContent.includes('Inspector selection')`);
  const selectionQuestion = sessions.get(id).chatHistory.at(-2);
  check(selectionQuestion.role === 'user' && selectionQuestion.content.includes('Summarize') && selectionQuestion.content.includes('int main(void) { return 0; }') && await evaluate(`document.getElementById('inspectAttachment').hidden`), 'The regular chat job saves a sent selection and clears the attachment');
  await send('Target.closeTarget', { targetId });
} catch (error) { report.failure = error.stack; console.error('BROWSER_FAILURE', error.message); process.exitCode = 1; }
finally {
  releaseGoalReview?.();
  release?.();
  for (const s of sessions.values()) jobManager.cancelSession(s, 'Test cleanup');
  ws?.close(); chrome?.kill('SIGTERM');
  if (listener) await new Promise(resolve => listener.close(resolve));
  await new Promise(resolve => upstream.close(resolve));
  if (container) await removeSandbox(container);
  fs.writeFileSync(path.join(output, 'reva-fix-browser-results.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
