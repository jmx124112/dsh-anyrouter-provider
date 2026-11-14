// Parse SSE independently of the host adapter for protocol regression tests.
export async function* parseSSE(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lines = [];
  let eventName = '';
  let completed = false;
  function frame() {
    const payload = lines.join('\n');
    lines = [];
    const name = eventName;
    eventName = '';
    if (!payload || payload === '[DONE]') return undefined;
    try {
      const event = JSON.parse(payload);
      if (event && typeof event === 'object' && !Array.isArray(event) && !event.type && name) event.type = name;
      return event;
    } catch {
      return undefined;
    }
  }
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // Keep a trailing CR until the next chunk arrives: it may begin CRLF.
      const consume = done ? buffer : buffer.replace(/\r$/, '');
      const parts = consume.split(/\r\n|\r|\n/);
      const tail = parts.pop();
      buffer = tail + (!done && buffer.endsWith('\r') ? '\r' : '');
      if (done && tail) parts.push(tail);
      for (const line of parts) {
        if (line === '') {
          const event = frame();
          if (event !== undefined) yield event;
        } else if (line.startsWith('data:')) {
          lines.push(line.slice(5).replace(/^ /, ''));
        } else if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        }
      }
      if (done) {
        const event = frame();
        if (event !== undefined) yield event;
        completed = true;
        break;
      }
    }
  } finally {
    if (!completed) {
      try { await reader.cancel(); } catch { /* Preserve the original stream error. */ }
    }
    reader.releaseLock();
  }
}
