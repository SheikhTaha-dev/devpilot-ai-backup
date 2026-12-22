const test = require("node:test");
const assert = require("node:assert/strict");
const { getModelSamplingParameters } = require("../src/services/openaiModelPolicy");

test("lower reasoning effort is opt-in and scoped to Sol", () => {
  const old = process.env.GENERATION_SOL_REASONING_EFFORT;
  try {
    process.env.GENERATION_SOL_REASONING_EFFORT = "low";
    assert.deepEqual(getModelSamplingParameters("gpt-6.1-sol"), { reasoning_effort: "low" });
    assert.deepEqual(getModelSamplingParameters("gpt-6-luna"), { reasoning_effort: "medium" });
    assert.deepEqual(getModelSamplingParameters("gpt-4.1-mini"), { temperature: 0.2 });
    process.env.GENERATION_SOL_REASONING_EFFORT = "invalid";
    assert.deepEqual(getModelSamplingParameters("gpt-6.1-sol"), { reasoning_effort: "medium" });
  } finally {
    if (old === undefined) delete process.env.GENERATION_SOL_REASONING_EFFORT;
    else process.env.GENERATION_SOL_REASONING_EFFORT = old;
  }
});
