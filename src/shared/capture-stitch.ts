/**
 * 长截图拼接的**纯逻辑层**（零 DOM 依赖，可被审计脚本直接 require / import）。
 *
 * ## 为什么需要它
 * --------------
 * 长截图 = 同一区域连续截几段，纵向拼起来。问题是**用户每次滚动的距离不固定**：
 * 滚多了会漏内容（出现空隙），滚少了会重复（出现重叠）。
 *
 * 这里用**行签名**（每行的平均色）做匹配：
 * 上一段的底部若干行 与 下一段的顶部若干行 若内容相同，它们就是同一批像素，
 * 于是可以**自动裁掉重复部分**，拼出没有重复、也没有大段空隙的长图。
 */

/** 每行的平均色（0-255 三个通道）。 */
export function rowSignature(pixels: ArrayLike<number>, width: number, height: number, channels: number): Float64Array {
  const sig = new Float64Array(height * 3);
  if (width <= 0 || height <= 0) return sig;
  for (let y = 0; y < height; y += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    const base = y * width * channels;
    for (let x = 0; x < width; x += 1) {
      const i = base + x * channels;
      r += pixels[i];
      g += pixels[i + 1];
      b += pixels[i + 2];
    }
    const n = width || 1;
    sig[y * 3] = r / n;
    sig[y * 3 + 1] = g / n;
    sig[y * 3 + 2] = b / n;
  }
  return sig;
}

/** 两行签名之间的距离（0 = 完全一样，越大越不像）。 */
export function rowDistance(a: Float64Array, b: Float64Array, i: number, j: number): number {
  const dr = a[i * 3] - b[j * 3];
  const dg = a[i * 3 + 1] - b[j * 3 + 1];
  const db = a[i * 3 + 2] - b[j * 3 + 2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * 求上一段与下一段之间的**重叠行数**。
 *
 * @param prev 上一段的行签名
 * @param next 下一段的行签名
 * @param maxOverlap 最多允许裁掉多少行（不能超过任一段的高度）
 * @param tolerance 判定「同一行」的距离阈值（0-441，越小越严格）
 * @returns 需要从**下一段顶部裁掉**的行数；0 表示没有检测到重叠
 */
export function findOverlap(
  prev: Float64Array,
  next: Float64Array,
  maxOverlap: number,
  tolerance = 26
): number {
  const prevH = Math.floor(prev.length / 3);
  const nextH = Math.floor(next.length / 3);
  const limit = Math.min(maxOverlap, prevH, nextH);
  if (limit <= 0) return 0;
  // 从大重叠往小试：重叠越多越罕见，先命中更可信
  for (let k = limit; k >= 1; k -= 1) {
    // 上一段的末尾 k 行 对 下一段的开头 k 行
    let worst = 0;
    for (let j = 0; j < k; j += 1) {
      const d = rowDistance(prev, next, prevH - k + j, j);
      if (d > worst) worst = d;
    }
    if (worst <= tolerance) return k;
  }
  return 0;
}

/**
 * 按重叠量算最终拼接高度。
 * @param heights 每段的高度（像素）
 * @param overlaps 相邻两段之间裁掉的行数（长度 = heights.length - 1）
 */
export function stitchHeight(heights: number[], overlaps: number[]): number {
  let total = 0;
  for (let i = 0; i < heights.length; i += 1) {
    total += heights[i];
    if (i < overlaps.length) total -= Math.min(overlaps[i], heights[i]);
  }
  return Math.max(0, total);
}

/**
 * 判断一段拼接是否「可疑地跳变」（相邻两段之间既没重叠、也没连续内容）。
 * 只用于给用户提示，不阻断。
 */
export function looksDiscontinuous(prevH: number, nextH: number, overlap: number): boolean {
  return overlap === 0 && prevH > 0 && nextH > 0;
}
