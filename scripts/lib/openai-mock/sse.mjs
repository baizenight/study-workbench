export function writeSseEvent(response, payload) {
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export function writeOpenAiStream(response, model, deltas, finishReason) {
  const base = {
    id: 'chatcmpl-skill-verify',
    object: 'chat.completion.chunk',
    created: 1,
    model
  };
  for (const delta of deltas) {
    writeSseEvent(response, { ...base, choices: [{ index: 0, delta, finish_reason: null }] });
  }
  writeSseEvent(response, {
    ...base,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
  });
  response.write('data: [DONE]\n\n');
  response.end();
}
