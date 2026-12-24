// Curated reverse-engineering skills that ship with REVA. Admins can add them
// from the Skills tab (Quick add) and edit or delete them like any other skill.
export const SKILL_PRESETS = [
  {
    key: 'edr-driver-hunt',
    name: 'EDR/AV kernel driver vulnerability hunting',
    description: 'Manually audit signed EDR/AV kernel drivers for memory-safety and lifecycle bugs',
    agents: ['chat'],
    instructions: [
      'Treat this as authorized vulnerability research on an isolated analysis VM.',
      'Collect the product\'s signed kernel drivers (DriverStore, System32\\drivers, or the installer payload), record SHA-256 and signature/publisher, and prioritize mini-filter drivers and drivers that create communication ports or device objects.',
      '',
      'Static review with IDA/Ghidra:',
      '- Start at DriverEntry and list DriverObject->MajorFunction handlers; resolve IOCTL codes with CTL_CODE and note the access mask (FILE_ANY_ACCESS vs READ/WRITE) and buffer method.',
      '- On mini-filters, inspect FLT_REGISTRATION and FltCreateCommunicationPort callbacks: ConnectNotifyCallback, DisconnectNotifyCallback and especially MessageNotifyCallback, which parses user-mode FilterSendMessage data.',
      '- Trace every length-controlled copy (memcpy/memmove/RtlCopyMemory) back to the user-controlled size or offset. Flag unchecked length, integer overflow or wrapping in size arithmetic, unchecked alignment, missing ProbeForRead/ProbeForWrite on METHOD_NEITHER buffers, pool allocations using attacker-controlled size, and copies into fixed-size stack or pool buffers.',
      '- Review IRP completion paths for double completion: a helper may call IoCompleteRequest and still return to a caller that completes the same IRP again. Also check missing status assignment, use-after-free of the IRP or buffer, and missing cancel routines.',
      '',
      'Runtime validation on a snapshot VM with kernel debugging:',
      '- WinDbg without PDB: get the loaded module base with lm, rebase IDA to that base, then break at the suspicious copy or callback offset (driver+0xNNNN) and confirm your input reaches it.',
      '- Deliver input from low privilege where possible: CreateFileW on the device with zero desired access plus DeviceIoControl, or FilterSendMessage for a filter port. Use the smallest input that exercises the path.',
      '- On a crash, capture the bugcheck and call stack, run !analyze -v, and map the faulting offset back to the decompiled function.',
      '',
      'Report verified offsets, IOCTL codes, access masks, call stacks and hashes; distinguish a reachable crash (DoS) from a memory-corruption primitive, and state what evidence is still missing before claiming exploitation. Never load or test untrusted drivers on production or networked hosts.',
    ].join('\n'),
  },
  {
    key: 'driver-attack-surface',
    name: 'Windows kernel driver attack-surface mapping',
    description: 'Enumerate reachable device, IOCTL and filter-manager entry points before deeper analysis',
    agents: ['chat', 'inspector'],
    instructions: [
      'Map how a low-privileged user can reach the driver before hunting bugs:',
      '1. In DriverEntry, list IoCreateDevice and IoCreateSymbolicLink; record the device name, symlink, DeviceType, required access and whether a default security descriptor restricts open.',
      '2. Dump the IRP_MJ_DEVICE_CONTROL / INTERNAL_DEVICE_CONTROL handlers, decode every IOCTL with CTL_CODE (device type, function, method, access), and group buffered (METHOD_BUFFERED), direct (METHOD_IN_DIRECT/OUT_DIRECT) and neither (METHOD_NEITHER) handlers.',
      '3. For each method, check user-buffer validation: buffered handlers use SystemBuffer with InputBufferLength/OutputBufferLength; direct handlers must MmGetSystemAddressForMdlSafe; METHOD_NEITHER must ProbeForRead/ProbeForWrite and wrap accesses in try/except using the user virtual addresses.',
      '4. On filter drivers, inspect FltCreateCommunicationPort and the Connect/Disconnect/Message callbacks, plus FilterSendMessage message IDs and lengths.',
      '5. Note any create/close/cleanup path that stores user-controlled state for later IOCTLs, and any reference to file objects, sections, tokens or PIDs that could cross privilege boundaries.',
      '6. Verify reachability from a normal user with a minimal CreateFileW/DeviceIoControl or FilterSendMessage harness before investing in exploitation.',
      'Report a table of device name, dispatch code, IOCTL, method, access mask, reachable from user mode (yes/no/unknown) and evidence.',
    ].join('\n'),
  },
  {
    key: 'ioctl-dispatch-review',
    name: 'IOCTL and dispatch routine security review',
    description: 'Audit IOCTL handlers for unsafe input, buffer and pointer handling',
    agents: ['chat', 'inspector'],
    instructions: [
      'For each reachable IOCTL or dispatch handler:',
      '- Confirm the expected input and output lengths and that the code uses InputBufferLength/OutputBufferLength or the MDL size, not attacker-supplied length fields, before reading or writing.',
      '- Check for integer overflow/truncation in size math (size_t vs ULONG, multiplications, -1 length), unchecked alignment, signed/unsigned confusion and off-by-one bounds.',
      '- On METHOD_NEITHER, verify ProbeForRead/ProbeForWrite on the user addresses and exception handling around every direct user-memory access; kernel pointers must never be trusted.',
      '- Check whether user data controls a pool allocation size, allocation tag, copy length, array index, callback function pointer, or the destination of a write; note the resulting primitive (out-of-bounds read/write, arbitrary write, type confusion).',
      '- Look for double fetches where a user buffer is read, validated, then re-read.',
      '- Review IRP lifecycle: status assignment, IoCompleteRequest exactly once, IoMarkIrpPending only with STATUS_PENDING, MDL cleanup and cancel-safe queues.',
      '- Prefer a concrete proof: IOCTL code, access mask, crafted input, observed crash or write, and the exact instruction/offset where control fails. Do not claim exploitability from a bounds-check observation alone.',
    ].join('\n'),
  },
  {
    key: 'irp-lifecycle-review',
    name: 'IRP lifecycle and double-completion review',
    description: 'Find double IoCompleteRequest, pending-IRP and lifetime bugs in kernel drivers',
    agents: ['chat', 'inspector'],
    instructions: [
      'Trace every path that can complete an IRP and prove it completes exactly once:',
      '- Build a call graph from the dispatch, worker, completion and cancel routines to every IoCompleteRequest/IoCompleteRequestEx call. Flag any path where a helper completes the IRP and its caller also completes the same IRP, or where an early return skips the required completion.',
      '- Check status handling: status must be set in Irp->IoStatus before completion, Information reflects bytes transferred, and the returned NTSTATUS matches it.',
      '- Verify IoMarkIrpPending is paired with STATUS_PENDING and that the dispatch routine does not complete a pended IRP from another path.',
      '- For asynchronous work, check reference counts, cancel routines, IoSetCancelRoutine ordering and that buffers/MDLs outlive the operation.',
      '- For filter-manager messages, check the MessageNotifyCallback path completes or returns correctly and does not free the message buffer before Filter Manager finishes.',
      '- Validate with kernel debugging: break at each completion site, feed the same request, and record which path runs. A double completion usually shows as bugcheck 0xBE, 0x0A or 0x50 with two IoCompleteRequest frames; include the call stack and offending offsets.',
      '- Separate crash-only DoS from an exploitable lifetime bug, and state the exact missing check.',
    ].join('\n'),
  },
  {
    key: 'kernel-crash-triage',
    name: 'Kernel crash triage and exploitability assessment',
    description: 'Turn a driver crash into a minimal, evidence-backed vulnerability report',
    agents: ['chat'],
    instructions: [
      'When a driver crashes, build a reproducible and honest report:',
      '1. Record the environment (Windows build, driver SHA-256, signature, load address), the exact input and the reproduction steps.',
      '2. In WinDbg, run !analyze -v; capture the bugcheck code and arguments, faulting module+offset, and the full call stack. Map the offset back to the decompiled function in IDA/Ghidra using the runtime base.',
      '3. Identify the failing operation: out-of-bounds read/write, write to read-only memory, use-after-free, double free/completion, pool corruption, null dereference or unhandled exception.',
      '4. Determine the smallest input that reaches the fault and whether a low-privileged user can send it (CreateFileW + DeviceIoControl or FilterSendMessage). Note the required access mask and whether DELETE/READ/WRITE access is needed.',
      '5. Assess impact honestly: crash-only DoS, information disclosure, or a controllable write/read primitive. Check for a controlled size, offset and value; note mitigations (SMEP/SMAP, kCFG, HVCI, KASLR) that affect exploitation.',
      '6. Verify once more from a clean snapshot and attach the dump, stack, IOCTL/input and hashes. Distinguish verified facts from hypotheses and identify the concrete blocker if impact cannot be decided.',
    ].join('\n'),
  },
];

/** Build ready-to-store skill objects for first-run seeding. */
export function seededSkills(newId, now) {
  return SKILL_PRESETS.map((preset) => ({
    id: newId(),
    name: preset.name,
    description: preset.description,
    instructions: preset.instructions,
    agents: [...preset.agents],
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }));
}
