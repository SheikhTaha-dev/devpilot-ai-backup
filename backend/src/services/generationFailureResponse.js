const GENERATION_FAILURES = Object.freeze({
  PROVIDER_NOT_CONFIGURED: [503, "AI generation is not configured on the server."],
  VISION_MODEL_REQUIRED: [503, "The configured AI model cannot process the selected visual references."],
  PROVIDER_UNAVAILABLE: [502, "Could not reach the AI provider. Check the backend network connection and try again."],
  PROVIDER_TIMEOUT: [504, "The AI provider did not respond before the generation deadline. Please retry, or reduce the project scope and attached references."],
  GENERATION_BUDGET_EXHAUSTED: [504, "Project generation exceeded the server execution budget. Please retry with a smaller project or fewer references."],
  GENERATION_CALL_LIMIT_EXCEEDED: [504, "Project generation reached its bounded provider-call limit. Reduce project scope and retry."],
  GENERATION_CANCELLED: [499, "Generation was stopped. The previous project remains available."],
  PROVIDER_QUOTA_EXHAUSTED: [503, "The AI provider has no remaining quota. Ask the project administrator to restore API credits before retrying."],
  PROVIDER_ERROR: [502, "The AI provider could not complete this generation. Please try again."],
  MALFORMED_PROVIDER_RESPONSE: [502, "The AI provider returned an invalid generation response. Please try again."],
  INCOMPLETE_PROVIDER_RESPONSE: [502, "The AI provider stopped before completing the generated project. Retry with a smaller or more focused project request."],
  GENERATION_MANIFEST_INVALID: [422, "The AI provider could not produce a safe, consistent file plan for this project. Clarify the requirements and retry."],
  UNEXPECTED_BACKEND_SCOPE: [422, "The frontend-only generation plan produced unexpected backend scope. Remove backend files or retry generation."],
  STAGED_FILE_INVALID: [422, "The AI provider returned an invalid staged file response. Retry generation."],
  STAGED_FILE_INCOMPLETE: [502, "The AI provider could not complete one project file within the output limit. Reduce that feature's scope and retry."],
  GENERATION_OUTPUT_LIMIT_EXCEEDED: [422, "Generated project output exceeded the configured staged size limit. Reduce the project scope and retry."],
  STAGED_WORKFLOW_INFEASIBLE: [422, "The staged project plan cannot safely fit within the available generation window. Reduce the project scope or selected pages and try again."],
  STAGED_COMPLETION_NOT_AUTHORIZED: [422, "The staged generation did not produce a complete authorized project. The previous project remains available."],
  FRONTEND_BACKEND_ROUTE_MISSING: [422, "The generated frontend calls a backend route that was not proven to exist. The project was not saved."],
  FRONTEND_BACKEND_METHOD_MISMATCH: [422, "The generated frontend and backend use incompatible HTTP methods for a route. The project was not saved."],
  FRONTEND_BACKEND_INTEGRATION_INCONCLUSIVE: [422, "Required frontend/backend integration evidence was inconclusive. The project was not saved."],
  FRONTEND_BACKEND_INTEGRATION_UNAVAILABLE: [503, "Required frontend/backend integration evidence was unavailable. The project was not saved."],
  FRONTEND_BACKEND_INTEGRATION_INVALID: [422, "The generated frontend/backend integration did not pass validation. The project was not saved."],
  INVALID_GENERATED_PROJECT: [422, "The generated project did not pass validation. Review the project requirements and try again."],
  QUALITY_REPAIR_FAILED: [422, "The generated website did not pass preview styling checks after one targeted repair attempt. Review the requirements or try again."],
  REQUEST_OUTCOME_VERIFICATION_FAILED: [422, "The generated change could not be verified against the requested outcome, so the previous project was preserved."],
  QUALITY_REPAIR_PROVIDER_FAILED: [502, "The initial output failed quality checks and the AI provider could not complete the repair request. Please retry generation."],
  ASSET_UNAVAILABLE: [409, "A selected asset is unavailable. Remove it or select an available asset, then retry."],
  ASSET_PROCESSING_FAILED: [422, "A selected asset could not be processed. Check the file and try again."],
  INSPIRATION_UNAVAILABLE: [409, "A selected inspiration is unavailable. Remove it or select another inspiration, then retry."],
  ASSET_NOT_USED: [422, "The generated project did not use a selected image. Retry generation or revise the asset instructions."],
  FOLLOW_UP_FILE_PRESERVATION_FAILED: [422, "The AI follow-up did not preserve the existing project files safely. No project files were changed."],
  FOLLOW_UP_PERSISTENCE_FAILED: [500, "The AI change was generated but could not be saved. The previous project remains unchanged. Please retry."],
  FRONTEND_BUILD_CHECK_FAILED: [422, "The generated frontend did not pass the offline compile check. The project was not saved."],
  FRONTEND_BUILD_IMPORT_UNRESOLVED: [422, "The generated frontend contains an unresolved local import. The project was not saved."],
  FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED: [422, "The generated frontend uses an unsupported or undeclared dependency. The project was not saved."],
  FRONTEND_BUILD_TIMEOUT: [504, "The generated frontend compile check exceeded its safety limit. The project was not saved."],
  FRONTEND_BUILD_OUTPUT_TOO_LARGE: [422, "The generated frontend compile output exceeded its safety limit. The project was not saved."],
  FRONTEND_BUILD_CHECK_UNAVAILABLE: [503, "The offline frontend compile check was unavailable. The project was not saved."],
  LAYOUT_IDENTITY_INVALID: [422, "The generated project did not satisfy its source layout contract. The project was not saved."],
  SHOWCASE_SOURCE_SCOPE_INVALID: [422, "The generated one-page showcase did not contain a valid frontend source. The project was not saved."],
  SHOWCASE_SECTION_ANCHOR_INVALID: [422, "The generated one-page showcase did not render all planned section anchors. The project was not saved."],
  SHOWCASE_NAVIGATION_INVALID: [422, "The generated one-page showcase did not provide all planned in-page navigation targets. The project was not saved."],
  SHOWCASE_EXTRA_PUBLIC_ROUTE: [422, "The generated one-page showcase declared an unsupported additional public route. The project was not saved."],
});

function getGenerationFailureResponse(error) {
  const code = error?.code;
  if (code === "GENERATION_BUDGET_EXHAUSTED" && error?.budgetFailureType === "protected-reserve-admission-refused") {
    return {
      status: 504,
      code,
      requestId: error?.generationId || null,
      message: "The remaining generation window could not safely fit the remaining project work. Please retry with a smaller project or fewer references.",
    };
  }
  if (code === "GENERATION_BUDGET_EXHAUSTED" && error?.budgetFailureType === "provider-timeout-deadline") {
    return {
      status: 504,
      code,
      requestId: error?.generationId || null,
      message: "The AI provider request reached the generation deadline. Please retry, or reduce the project scope and attached references.",
    };
  }
  const mapped = GENERATION_FAILURES[code];
  if (mapped) {
    const [status, message] = mapped;
    // Preserve safe, actionable validation details for application-generated errors.
    const useErrorMessage = (status === 422 || code === "QUALITY_REPAIR_PROVIDER_FAILED")
      && code !== "REQUEST_OUTCOME_VERIFICATION_FAILED"
      && code !== "STAGED_WORKFLOW_INFEASIBLE"
      && typeof error?.message === "string";
    const baseMessage = useErrorMessage ? error.message.slice(0, 500) : message;
    const diagnosticCodes = ["LAYOUT_IDENTITY_INVALID", "SHOWCASE_SOURCE_SCOPE_INVALID", "SHOWCASE_SECTION_ANCHOR_INVALID", "SHOWCASE_NAVIGATION_INVALID", "SHOWCASE_EXTRA_PUBLIC_ROUTE"].includes(code)
      ? [...new Set((Array.isArray(error?.issueCodes) ? error.issueCodes : [])
        .filter((value) => typeof value === "string" && /^[A-Z0-9_]{1,64}$/.test(value)))].slice(0, 8)
      : [];
    const diagnosticSuffix = diagnosticCodes.length ? ` Validation codes: ${diagnosticCodes.join(", ")}.` : "";
    return { status, code, requestId: error?.generationId || null, message: `${baseMessage}${diagnosticSuffix}`.slice(0, 500) };
  }
  return { status: 500, code: "GENERATION_INTERNAL_ERROR", requestId: error?.generationId || null, message: "Project generation failed due to a server error. Please try again." };
}

module.exports = { getGenerationFailureResponse };
