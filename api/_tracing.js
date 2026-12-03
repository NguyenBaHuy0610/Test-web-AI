// Đo lường AI bằng Langfuse (tầng 1 của lộ trình nâng cấp từ repo công khai).
// - Chỉ bật khi có LANGFUSE_PUBLIC_KEY + LANGFUSE_SECRET_KEY; thiếu key thì
//   mọi hàm ở đây thành no-op, ACE chạy như cũ.
// - Không bao giờ ném lỗi ra ngoài: hỏng đo lường không được làm hỏng ACE.
// - Nội dung gửi đi được cắt ngắn; đặt LANGFUSE_RECORD_CONTENT=0 để chỉ gửi
//   số liệu (model, token, độ trễ, kết quả trích hành động), không gửi nội dung chat.
// Tên file bắt đầu bằng "_" nên Vercel không coi đây là một endpoint.

const MAX_CONTENT_CHARS = 4000;
const FLUSH_TIMEOUT_MS = 2500;

let processor = null;
let tracing = null;
let initTried = false;
let config = null;

function recordContent() {
  return String(config?.recordContent ?? process.env.LANGFUSE_RECORD_CONTENT ?? "1") !== "0";
}

// Nhận cấu hình từ env của handler (server local nạp .env vào object env,
// Vercel dùng process.env). Gọi trước withTrace/generation; chỉ khởi tạo một lần.
function configure(env) {
  if (config) return;
  const source = env || {};
  config = {
    publicKey: source.LANGFUSE_PUBLIC_KEY || process.env.LANGFUSE_PUBLIC_KEY,
    secretKey: source.LANGFUSE_SECRET_KEY || process.env.LANGFUSE_SECRET_KEY,
    baseUrl: source.LANGFUSE_BASE_URL || process.env.LANGFUSE_BASE_URL || "https://cloud.langfuse.com",
    environment: source.LANGFUSE_ENVIRONMENT || process.env.LANGFUSE_ENVIRONMENT || source.VERCEL_ENV || process.env.VERCEL_ENV || "development",
    recordContent: source.LANGFUSE_RECORD_CONTENT ?? process.env.LANGFUSE_RECORD_CONTENT
  };
}

function clip(value) {
  if (!recordContent()) return undefined;
  if (value == null) return undefined;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text == null) return undefined;
  return text.length > MAX_CONTENT_CHARS
    ? text.slice(0, MAX_CONTENT_CHARS) + `…[cắt, tổng ${text.length} ký tự]`
    : text;
}

function init() {
  if (initTried) return processor;
  initTried = true;
  configure();
  if (!config.publicKey || !config.secretKey) return null;
  try {
    const { LangfuseSpanProcessor } = require("@langfuse/otel");
    const { NodeTracerProvider } = require("@opentelemetry/sdk-trace-node");
    tracing = require("@langfuse/tracing");
    processor = new LangfuseSpanProcessor({
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      baseUrl: config.baseUrl,
      // Serverless: gửi ngay khi span kết thúc, không giữ trong batch.
      exportMode: "immediate"
    });
    const provider = new NodeTracerProvider({ spanProcessors: [processor] });
    provider.register();
  } catch (error) {
    console.warn("[Langfuse] Không khởi tạo được, tắt đo lường:", error.message);
    processor = null;
    tracing = null;
  }
  return processor;
}

function enabled() {
  return Boolean(init());
}

const noopObservation = {
  update() {},
  end() {}
};

// Bọc một yêu cầu ACE/timeline trong một trace Langfuse.
// attrs: { userId, sessionId, tags, metadata, input }
// fn(span) trả về kết quả; span.update({ output, metadata, level, statusMessage }) để ghi thêm.
async function withTrace(name, attrs, fn) {
  if (!enabled()) return fn(noopObservation);
  const safeAttrs = attrs || {};
  let fnDone = false;
  let fnResult;
  let fnError = null;
  try {
    await tracing.propagateAttributes(
      {
        traceName: name,
        userId: safeAttrs.userId,
        sessionId: safeAttrs.sessionId,
        tags: safeAttrs.tags,
        metadata: safeAttrs.metadata,
        environment: config?.environment || "development"
      },
      () =>
        tracing.startActiveObservation(name, async (span) => {
          span.update({ input: clip(safeAttrs.input), metadata: safeAttrs.metadata });
          try {
            fnResult = await fn(span);
            fnDone = true;
          } catch (error) {
            fnError = error;
            span.update({
              level: "ERROR",
              statusMessage: String(error?.message || error).slice(0, 500)
            });
            throw error;
          }
        })
    );
  } catch (error) {
    // Lỗi do fn ném ra (lỗi ACE thật) phải giữ nguyên; lỗi của tầng đo
    // lường thì không được làm hỏng yêu cầu và tuyệt đối không chạy lại fn
    // khi fn đã chạy xong (tránh gọi AI hai lần).
    if (fnError) throw fnError;
    if (fnDone) return fnResult;
    console.warn("[Langfuse] Lỗi đo lường, chạy không đo:", error?.message || error);
    return fn(noopObservation);
  }
  return fnResult;
}

// Một lần gọi model (mỗi lần thử một model là một generation).
// Trả về { succeed({output, usage, metadata}), fail(error, metadata) }.
function generation(name, { model, provider, input, modelParameters } = {}) {
  if (!enabled()) return { succeed() {}, fail() {} };
  let obs;
  try {
    obs = tracing.startObservation(
      name,
      {
        model,
        input: clip(input),
        modelParameters: { provider, ...(modelParameters || {}) }
      },
      { asType: "generation" }
    );
  } catch (error) {
    console.warn("[Langfuse] Không tạo được generation:", error?.message || error);
    return { succeed() {}, fail() {} };
  }
  let ended = false;
  const finish = (attrs) => {
    if (ended) return;
    ended = true;
    try {
      obs.update(attrs);
      obs.end();
    } catch (error) {
      console.warn("[Langfuse] Không kết thúc được generation:", error?.message || error);
    }
  };
  return {
    succeed({ output, usage, metadata } = {}) {
      const usageDetails = {};
      if (usage) {
        if (Number.isFinite(usage.input)) usageDetails.input = usage.input;
        if (Number.isFinite(usage.output)) usageDetails.output = usage.output;
        if (Number.isFinite(usage.total)) usageDetails.total = usage.total;
      }
      finish({
        output: clip(output),
        usageDetails: Object.keys(usageDetails).length ? usageDetails : undefined,
        metadata
      });
    },
    fail(error, metadata) {
      finish({
        level: "ERROR",
        statusMessage: String(error?.message || error).slice(0, 500),
        metadata
      });
    }
  };
}

// Gửi nốt dữ liệu trước khi hàm serverless kết thúc. Có trần thời gian để
// không làm chậm phản hồi quá mức; lỗi gửi chỉ ghi log.
async function flush() {
  if (!processor) return;
  try {
    await Promise.race([
      processor.forceFlush(),
      new Promise((resolve) => setTimeout(resolve, FLUSH_TIMEOUT_MS))
    ]);
  } catch (error) {
    console.warn("[Langfuse] Gửi dữ liệu đo lường thất bại:", error?.message || error);
  }
}

module.exports = { withTrace, generation, flush, enabled, configure };
