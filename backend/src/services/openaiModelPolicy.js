const GPT_6_LUNA_PATTERN = /^gpt-6-luna(?:-|$)/i;
const GPT_6_1_SOL_PATTERN = /^gpt-6\.1-sol(?:-|$)/i;
const GPT_4_1_PATTERN = /^gpt-4\.1(?:-|$)/i;

const GPT_6_LUNA_MAX_COMPLETION_TOKENS = 128000;
const GPT_6_1_SOL_MAX_COMPLETION_TOKENS = 128000;
const GPT_4_1_MAX_COMPLETION_TOKENS = 32768;
const DEFAULT_MAX_COMPLETION_TOKENS = 32768;

function isGpt6LunaModel(model) {
  return GPT_6_LUNA_PATTERN.test(typeof model === "string" ? model : "");
}

function isGpt61SolModel(model) {
  return GPT_6_1_SOL_PATTERN.test(typeof model === "string" ? model : "");
}

function usesRestrictedReasoningSampling(model) {
  return isGpt6LunaModel(model) || isGpt61SolModel(model);
}

function modelSupportsImageInput(model) {
  return usesRestrictedReasoningSampling(model)
    || /^(?:gpt-4\.1(?:-|$)|gpt-4o(?:-|$)|gpt-4\.5(?:-|$)|gpt-5(?:-|$)|o[134](?:-|$))/i.test(model || "");
}

function modelSupportsStructuredOutputs(model) {
  return usesRestrictedReasoningSampling(model)
    || /^(?:gpt-4\.1(?:-|$)|gpt-4o(?:-|$)|gpt-5(?:-|$))/i.test(model || "");
}

function getModelMaximumCompletionTokens(model) {
  if (isGpt6LunaModel(model)) return GPT_6_LUNA_MAX_COMPLETION_TOKENS;
  if (isGpt61SolModel(model)) return GPT_6_1_SOL_MAX_COMPLETION_TOKENS;
  if (GPT_4_1_PATTERN.test(typeof model === "string" ? model : "")) return GPT_4_1_MAX_COMPLETION_TOKENS;
  return null;
}

function getConfiguredMaxCompletionTokens(model) {
  const modelMaximum = getModelMaximumCompletionTokens(model);
  if (!Number.isInteger(modelMaximum)) return undefined;
  const configured = Number(process.env.OPENAI_MAX_COMPLETION_TOKENS);
  if (Number.isInteger(configured) && configured > 0) return Math.min(configured, modelMaximum);
  return Math.min(DEFAULT_MAX_COMPLETION_TOKENS, modelMaximum);
}

function getModelSamplingParameters(model, { review = false } = {}) {
  if (isGpt61SolModel(model) && process.env.GENERATION_SOL_REASONING_EFFORT === "low") {
    return { reasoning_effort: "low" };
  }
  if (usesRestrictedReasoningSampling(model)) return { reasoning_effort: "medium" };
  return { temperature: review ? 0 : 0.2 };
}

function applyModelSamplingPolicy(payload = {}, options = {}) {
  const next = { ...payload };
  if (usesRestrictedReasoningSampling(next.model)) {
    for (const parameter of ["temperature", "top_p", "top_logprobs", "logprobs"]) {
      delete next[parameter];
    }
  }
  return {
    ...next,
    ...getModelSamplingParameters(next.model, options),
  };
}

module.exports = {
  GPT_6_LUNA_MAX_COMPLETION_TOKENS,
  GPT_6_1_SOL_MAX_COMPLETION_TOKENS,
  isGpt6LunaModel,
  isGpt61SolModel,
  modelSupportsImageInput,
  modelSupportsStructuredOutputs,
  getModelMaximumCompletionTokens,
  getConfiguredMaxCompletionTokens,
  getModelSamplingParameters,
  applyModelSamplingPolicy,
};
