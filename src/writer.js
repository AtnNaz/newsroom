export function createWriter(settings, llm) {
  const s = settings.all();
  let model = s.writerModel || s.model;
  return {
    get model() {
      return model;
    },
    async write(args) {
      try {
        return await llm.chatJson({ ...args, model });
      } catch (err) {
        if (model === s.model || !s.model || (err.code !== 'model_missing' && err.message !== 'model_missing')) throw err;
        model = s.model;
        return llm.chatJson({ ...args, model });
      }
    },
  };
}
