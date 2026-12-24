// Native wire formats share REVA's internal chat messages and tool messages.
export const nativeTurn = Symbol('nativeTurn');

function textOf(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map(part => part?.text || '').join('\n') : '';
}

function toolArgs(value) {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function toolCall(id, name, args) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args || {}) } };
}

function reply(text, calls, finishReason, inputTokens, outputTokens, totalTokens) {
  const message = { role: 'assistant', content: text || null };
  if (calls.length) message.tool_calls = calls;
  const usage = [inputTokens, outputTokens, totalTokens].some(Number.isFinite) ? {
    prompt_tokens: inputTokens || 0,
    completion_tokens: outputTokens || 0,
    total_tokens: totalTokens ?? ((inputTokens || 0) + (outputTokens || 0)),
  } : undefined;
  return { choices: [{ message, finish_reason: calls.length ? 'tool_calls' : finishReason }], usage };
}

function splitMessages(messages) {
  const instructions = [];
  const conversation = [];
  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') instructions.push(textOf(message.content));
    else conversation.push(message);
  }
  return { instructions: instructions.filter(Boolean).join('\n\n'), conversation };
}

function appendTurn(turns, role, field, parts) {
  if (!parts.length) return;
  const previous = turns.at(-1);
  if (previous?.role === role) previous[field].push(...parts);
  else turns.push({ role, [field]: parts });
}

function anthropicRequest(config, body) {
  const { instructions, conversation } = splitMessages(body.messages);
  const messages = [];
  for (const message of conversation) {
    const text = textOf(message.content);
    if (message.role === 'tool') {
      appendTurn(messages, 'user', 'content', [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: text }]);
      continue;
    }
    const content = text ? [{ type: 'text', text }] : [];
    for (const call of message.tool_calls || []) {
      content.push({ type: 'tool_use', id: call.id, name: call.function.name, input: toolArgs(call.function.arguments) });
    }
    appendTurn(messages, message.role, 'content', content);
  }
  const result = { model: config.model, messages, max_tokens: body.max_tokens || 4096 };
  if (instructions) result.system = instructions;
  if (body.temperature !== undefined) result.temperature = body.temperature;
  if (body.tools?.length) {
    result.tools = body.tools.map(({ function: fn }) => ({
      name: fn.name, description: fn.description, input_schema: fn.parameters,
    }));
  }
  return result;
}

function anthropicReply(data) {
  const parts = data?.content || [];
  const text = parts.filter(part => part.type === 'text').map(part => part.text).join('\n');
  const calls = parts.filter(part => part.type === 'tool_use').map(part => toolCall(part.id, part.name, part.input));
  return reply(text, calls, data?.stop_reason, data?.usage?.input_tokens, data?.usage?.output_tokens);
}

function geminiRequest(config, body) {
  const { instructions, conversation } = splitMessages(body.messages);
  const contents = [];
  const callsById = new Map();
  for (const message of conversation) {
    const text = textOf(message.content);
    if (message.role === 'tool') {
      const call = callsById.get(message.tool_call_id);
      if (!call) continue;
      const functionResponse = { name: call.name, response: { output: text } };
      if (call.nativeId) functionResponse.id = call.nativeId;
      appendTurn(contents, 'user', 'parts', [{ functionResponse }]);
      continue;
    }
    const previous = message[nativeTurn];
    const geminiParts = previous?.baseUrl === config.baseUrl && previous?.model === config.model ? previous.parts : null;
    const parts = text ? [{ text }] : [];
    const nativeCalls = geminiParts?.filter(part => part.functionCall) || [];
    for (const [index, call] of (message.tool_calls || []).entries()) {
      const name = call.function.name;
      callsById.set(call.id, { name, nativeId: nativeCalls[index]?.functionCall.id });
      parts.push({ functionCall: { name, args: toolArgs(call.function.arguments) } });
    }
    appendTurn(contents, message.role === 'assistant' ? 'model' : 'user', 'parts', geminiParts || parts);
  }
  const result = { contents };
  if (instructions) result.systemInstruction = { parts: [{ text: instructions }] };
  if (body.tools?.length) {
    result.tools = [{ functionDeclarations: body.tools.map(({ function: fn }) => ({
      name: fn.name, description: fn.description, parametersJsonSchema: fn.parameters,
    })) }];
  }
  const generationConfig = {};
  if (body.temperature !== undefined) generationConfig.temperature = body.temperature;
  if (body.max_tokens) generationConfig.maxOutputTokens = body.max_tokens;
  if (Object.keys(generationConfig).length) result.generationConfig = generationConfig;
  return result;
}

function geminiReply(data, config) {
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const text = parts.filter(part => !part.thought).map(part => part.text || '').join('');
  const calls = parts.filter(part => part.functionCall).map(({ functionCall }, index) =>
    toolCall(functionCall.id || `gemini_call_${index}`, functionCall.name, functionCall.args)
  );
  const usage = data?.usageMetadata;
  const outputTokens = (usage?.candidatesTokenCount || 0) + (usage?.thoughtsTokenCount || 0);
  const result = reply(text, calls, candidate?.finishReason || data?.promptFeedback?.blockReason, usage?.promptTokenCount, usage ? outputTokens : undefined, usage?.totalTokenCount);
  // Gemini can require signed parts from the previous tool turn. Keep them in
  // memory for this provider's continuation and out of the rendered answer.
  if (calls.length) result.choices[0].message[nativeTurn] = { baseUrl: config.baseUrl, model: config.model, parts };
  return result;
}

function ollamaRequest(config, body) {
  const callsById = new Map();
  const messages = body.messages.map(message => {
    const content = textOf(message.content);
    if (message.role === 'tool') return { role: 'tool', content, tool_name: callsById.get(message.tool_call_id) };
    const result = { role: message.role === 'developer' ? 'system' : message.role, content };
    if (message.tool_calls?.length) {
      result.tool_calls = message.tool_calls.map(call => {
        callsById.set(call.id, call.function.name);
        return { function: { name: call.function.name, arguments: toolArgs(call.function.arguments) } };
      });
    }
    return result;
  });
  const result = { model: config.model, messages, stream: false };
  if (body.tools?.length) result.tools = body.tools;
  if (body.temperature !== undefined || body.max_tokens) {
    result.options = { temperature: body.temperature, num_predict: body.max_tokens };
  }
  return result;
}

function ollamaReply(data) {
  const message = data?.message;
  const calls = (message?.tool_calls || []).map(({ function: fn }, index) =>
    toolCall(`ollama_call_${index}`, fn?.name, toolArgs(fn?.arguments))
  );
  return reply(textOf(message?.content), calls, data?.done_reason, data?.prompt_eval_count, data?.eval_count);
}

export const nativeLlm = {
  anthropic: {
    chatPath: () => 'messages',
    modelsPath: 'models',
    request: anthropicRequest,
    parse: anthropicReply,
  },
  gemini: {
    chatPath: model => `models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`,
    modelsPath: 'models',
    request: geminiRequest,
    parse: geminiReply,
  },
  ollama: {
    chatPath: () => 'chat',
    modelsPath: 'tags',
    request: ollamaRequest,
    parse: ollamaReply,
  },
};
