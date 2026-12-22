const mongoose = require("mongoose");
const { validatePersistedDesignArtifact } = require("../generation/contracts/persistedDesignArtifact");

const assetSelectionSchema = new mongoose.Schema({
  assetId: { type: mongoose.Schema.Types.ObjectId, ref: "Asset", required: true },
  purpose: { type: String, enum: ["logo", "background", "content-image", "design-reference", "requirements-document", "icon-illustration", "portfolio-gallery", "other"], required: true },
  customPurpose: { type: String, trim: true, maxlength: 160, default: "" },
  placement: { type: String, enum: ["ai", "header", "footer", "hero", "product", "gallery", "section", "other"], default: "ai" },
  placementDetails: { type: String, trim: true, maxlength: 160, default: "" },
  instructions: { type: String, trim: true, maxlength: 1000, default: "" },
  order: { type: Number, min: 0, max: 19, default: 0 },
}, { _id: false });

const requirementsSchema = new mongoose.Schema(
  {
    projectType: {
      type: String,
      trim: true,
      default: "",
    },
    targetAudience: {
      type: String,
      trim: true,
      maxlength: 240,
      default: "",
    },
    designPreferences: {
      type: [String],
      default: [],
    },
    pages: {
      type: [String],
      default: [],
    },
    features: {
      type: [String],
      default: [],
    },
    devices: {
      type: [String],
      default: [],
    },
    notes: {
      type: String,
      trim: true,
      default: "",
    },
    assetIds: { type: [mongoose.Schema.Types.ObjectId], ref: "Asset", default: [] },
  },
  {
    _id: false,
  }
);

const inspirationSchema = new mongoose.Schema(
  {
    source: {
      type: String,
      trim: true,
      default: "",
    },
    inspirationId: {
      type: String,
      trim: true,
      default: "",
    },
    imageUrl: {
      type: String,
      trim: true,
      default: "",
    },
    assetId: { type: mongoose.Schema.Types.ObjectId, ref: "Asset", default: null },
  },
  {
    _id: false,
  }
);

const conversationMessageSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, trim: true, required: true, maxlength: 12000 },
    clientMessageId: { type: String, trim: true, maxlength: 100, default: "" },
    status: { type: String, enum: ["pending", "completed", "failed"], default: "completed" },
    // Delivery is independent from the follow-up generation outcome. A user
    // message is durable once the atomic project claim succeeds, even if the
    // subsequent provider or project-persistence work fails.
    deliveryStatus: { type: String, enum: ["sending", "sent", "failed"], default: "sent" },
    error: { type: String, trim: true, maxlength: 500, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const projectSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    projectName: {
      type: String,
      trim: true,
      default: "Untitled Project",
    },
    prompt: {
      type: String,
      trim: true,
      default: "",
    },
    requirements: {
      type: requirementsSchema,
      default: () => ({}),
    },
    inspirations: {
      type: [inspirationSchema],
      default: [],
    },
    // Project-specific roles let one library asset serve different purposes in different projects.
    assetSelections: { type: [assetSelectionSchema], default: [] },
    // Temporary presentation mode. Omitted/false preserves the normal
    // multi-page generation contract; true is validated again at generation
    // time so the client cannot silently broaden the scope.
    showcaseMode: { type: Boolean, default: false },
    // Nullable for backward compatibility with projects created before the
    // Requirements flow persisted the explicit Skip-assets decision.
    assetsSkipped: { type: Boolean, default: null },
    // Nullable for backward compatibility with projects created before the
    // Requirements flow persisted the explicit no-additional-notes choice.
    noAdditionalNotes: { type: Boolean, default: null },
    generationStatus: {
      type: String,
      enum: ["draft", "ready", "generating", "completed", "failed"],
      default: "draft",
    },
    generationStartedAt: { type: Date, default: null },
    generationCheckpoint: { type: String, select: false },
    generationRunId: { type: String, default: "", select: false },
    generationClientRequestId: { type: String, trim: true, maxlength: 120, default: "", select: false },
    generationCancellationRequested: { type: Boolean, default: false, select: false },
    generatedFiles: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    editorDesign: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    // Optional Stage A metadata for a future identity-aware visual editor.
    // Empty metadata keeps existing projects fully backward compatible.
    layoutIslands: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    // Accepted generation design guidance. This is deliberately separate from
    // editorDesign, which represents user-authored visual editor state.
    designArtifact: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      validate: {
        validator: (value) => value === null || value === undefined || validatePersistedDesignArtifact(value).valid,
        message: "The persisted generation design artifact is invalid.",
      },
    },
    conversation: {
      type: [conversationMessageSchema],
      default: [],
      validate: {
        validator: (messages) => messages.length <= 100,
        message: "A project conversation cannot contain more than 100 messages.",
      },
    },
    generationError: {
      type: String,
      default: "",
      maxlength: 500,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("Project", projectSchema);
