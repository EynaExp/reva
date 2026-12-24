export function eventIdentity(event) {
  return event.id || JSON.stringify(event);
}

export function eventConsumer(onEvent) {
  const seen = new Set();
  return event => {
    const key = eventIdentity(event);
    if (seen.has(key)) return;
    seen.add(key);
    onEvent(event);
  };
}
