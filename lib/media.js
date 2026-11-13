/**
 * 图片：附件引用 → 线上可用的 base64。
 *
 * dsh 的消息里图片只是一枚 `ImageAttachmentRef`（不可变 id + 尺寸），字节在
 * 附件服务里。`readImageRequest(ref, target)` 取的是**请求版本**——按目标
 * 尺寸重编码、字节数封顶，跟 commandcode 插件用的是同一条路。
 *
 * 两条线协议要的格式不同：
 *   responses  → `{ type: 'input_image', image_url: 'data:<mime>;base64,<b64>' }`
 *   anthropic  → `{ type: 'image', source: { type: 'base64', media_type, data } }`
 * 所以这里只负责取字节，格式化留给各自的 wire。
 */

import { longEdgeDimensions } from '@deepseek-ai/dsh-attachment';

/** 长边上限：与官方 CLI 及 commandcode 插件一致。 */
export const REQUEST_IMAGE_MAX_LONG_EDGE = 1568;
/** 编码后字节上限 1 MiB：超过这条线很多上游会直接 400。 */
export const REQUEST_IMAGE_MAX_ENCODED_BYTES = 1024 * 1024;

/**
 * 这张图在线上会占多少像素与字节。
 * @param ref - 附件引用。
 * @returns readImageRequest 的目标参数。
 */
export function requestImageTarget(ref) {
  const projected = longEdgeDimensions(ref.width, ref.height, REQUEST_IMAGE_MAX_LONG_EDGE);
  return {
    width: projected.width,
    height: projected.height,
    maxBytes: REQUEST_IMAGE_MAX_ENCODED_BYTES,
  };
}

/**
 * 收集一次请求里所有图片的字节。
 *
 * 一次生成里同一张图可能出现多次，按 attachmentId 复用同一份 base64。
 * 读取失败只跳过那一张（附上占位文本），不让一张坏图把整轮打挂。
 * 最多并发 4 张，避免内存峰值。
 * @param attachments - 附件服务，可能不存在（部署未挂载）。
 * @param messages - 请求消息。
 * @param signal - 取消信号。
 * @returns attachmentId → 请求版本（含 dataUrl / base64 / mediaType）。
 */
export async function prepareRequestImages(attachments, messages, signal) {
  const prepared = new Map();
  if (attachments === undefined || typeof attachments.readImageRequest !== 'function') {
    return prepared;
  }

  const wanted = new Map();
  for (const message of messages ?? []) {
    if (message.role !== 'user') continue;
    for (const block of message.content ?? []) {
      if (block.type !== 'image') continue;
      if (block.offloaded === true) continue;
      const ref = block.attachment;
      if (!ref?.attachmentId || wanted.has(ref.attachmentId)) continue;
      wanted.set(ref.attachmentId, ref);
    }
  }
  if (wanted.size === 0) return prepared;

  const entries = [...wanted.entries()];
  const concurrency = 4;
  for (let start = 0; start < entries.length; start += concurrency) {
    const slice = entries.slice(start, start + concurrency);
    await Promise.all(
      slice.map(async ([id, ref]) => {
        try {
          const version = await attachments.readImageRequest(ref, requestImageTarget(ref), signal);
          const base64 = Buffer.from(version.data).toString('base64');
          prepared.set(id, {
            base64,
            mediaType: version.mediaType,
            dataUrl: `data:${version.mediaType};base64,${base64}`,
            width: version.width,
            height: version.height,
            bytes: version.bytes,
          });
        } catch {
          // 单张读取失败按缺失处理，由调用方退化成占位文本。
        }
      }),
    );
  }
  return prepared;
}

/**
 * 估算一张图占多少视觉 token（仅用于上下文记账，非计费）。
 *
 * 通用规则：`ceil(width/28) × ceil(height/28)` 之后裁到一个上限，和主流厂商
 * 的公开算法同量级。拿到真实 usage 时以 provider 数字为准。
 * @param image - 请求版本的尺寸。
 * @returns token 估算值。
 */
export function estimateImageTokens(image) {
  if (image === undefined) return 0;
  const tiles = Math.ceil(image.width / 28) * Math.ceil(image.height / 28);
  return Math.min(Math.max(tiles, 85), 1600);
}
