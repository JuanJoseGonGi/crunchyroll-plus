// Crunchyroll+ Language-Agnostic Subtitle Auto-Sync (bit-packed Uint32Array + SWAR popcount)
// Aligns a fansub track against Crunchyroll's official subtitle track (e.g. en-US)
// purely by dialogue timing structure — immune to Widevine DRM and language differences.

(function () {
  if (window.CRPlusSync) return;

  // Fast 32-bit Hamming weight (SWAR popcount)
  function popcount32(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
  }

  /**
   * Builds a bit-packed Uint32Array dialogue-activity track sampled every `stepSec` seconds.
   * Each bit represents one time bin; returns { words, totalBits, numBins }.
   */
  function buildBitTrack(cues, durationSec, stepSec) {
    const numBins = Math.max(1, Math.ceil(durationSec / stepSec));
    const numWords = (numBins + 31) >>> 5;
    const words = new Uint32Array(numWords);

    for (let k = 0; k < cues.length; k++) {
      const c = cues[k];
      if (c.top) continue;
      const dur = c.end - c.start;
      if (dur < 0.25 || dur > 15) continue;
      const s = Math.max(0, Math.floor(c.start / stepSec));
      const e = Math.min(numBins - 1, Math.ceil(c.end / stepSec));
      for (let i = s; i <= e; i++) {
        words[i >>> 5] |= 1 << (i & 31);
      }
    }

    let totalBits = 0;
    for (let w = 0; w < numWords; w++) {
      totalBits += popcount32(words[w]);
    }
    return { words, totalBits, numBins };
  }

  /**
   * Computes Dice overlap score shifting `tgt` by `shiftBins` (32 bins per loop iteration).
   * Positive `shiftBins` means target cues should be moved LATER (+offsetSec).
   */
  function scoreBitShift(ref, tgt, shiftBins) {
    const denom = ref.totalBits + tgt.totalBits;
    if (denom === 0) return 0;

    const rWords = ref.words;
    const tWords = tgt.words;
    const rLen = rWords.length;
    const tLen = tWords.length;

    // For ref bit index i, target bit index is ti = i - shiftBins
    const wordShift = Math.floor(shiftBins / 32);
    const bitShift = shiftBins - wordShift * 32; // in [0..31]

    let overlap = 0;
    if (bitShift === 0) {
      const startW = Math.max(0, wordShift);
      const endW = Math.min(rLen, tLen + wordShift);
      for (let w = startW; w < endW; w++) {
        const v = rWords[w] & tWords[w - wordShift];
        if (v) overlap += popcount32(v);
      }
    } else {
      const invShift = 32 - bitShift;
      const startW = Math.max(0, wordShift);
      const endW = Math.min(rLen, tLen + wordShift + 1);
      for (let w = startW; w < endW; w++) {
        const twIdx = w - wordShift;
        const hi = twIdx >= 0 && twIdx < tLen ? tWords[twIdx] << bitShift : 0;
        const lo = twIdx - 1 >= 0 && twIdx - 1 < tLen ? tWords[twIdx - 1] >>> invShift : 0;
        const v = rWords[w] & (hi | lo);
        if (v) overlap += popcount32(v);
      }
    }

    return (2 * overlap) / denom;
  }

  /**
   * Finds best global offset in seconds within [-maxShiftSec, +maxShiftSec]
   * using a 2-pass coarse-to-fine bit-packed search.
   */
  function findBestOffset(refCues, tgtCues, options = {}) {
    const maxShiftSec = options.maxShiftSec ?? 45;
    if (!refCues?.length || !tgtCues?.length) {
      return { offsetSec: 0, confidence: 0 };
    }

    const maxTime =
      Math.max(refCues[refCues.length - 1].end || 0, tgtCues[tgtCues.length - 1].end || 0) + 5;

    // Pass 1: Coarse search (200ms bins)
    const coarseStep = 0.2;
    const refCoarse = buildBitTrack(refCues, maxTime, coarseStep);
    const tgtCoarse = buildBitTrack(tgtCues, maxTime, coarseStep);
    const maxCoarseBins = Math.ceil(maxShiftSec / coarseStep);

    let bestCoarseShift = 0;
    let bestCoarseScore = -1;
    let secondBestScore = -1;

    for (let shift = -maxCoarseBins; shift <= maxCoarseBins; shift++) {
      const s = scoreBitShift(refCoarse, tgtCoarse, shift);
      if (s > bestCoarseScore) {
        secondBestScore = bestCoarseScore;
        bestCoarseScore = s;
        bestCoarseShift = shift;
      } else if (s > secondBestScore) {
        secondBestScore = s;
      }
    }

    // Pass 2: Fine search (25ms bins) around best coarse shift (+/- 0.5s)
    const fineStep = 0.025;
    const refFine = buildBitTrack(refCues, maxTime, fineStep);
    const tgtFine = buildBitTrack(tgtCues, maxTime, fineStep);
    const centerFine = Math.round((bestCoarseShift * coarseStep) / fineStep);
    const fineRadius = Math.ceil(0.5 / fineStep);

    let bestFineShift = centerFine;
    let bestFineScore = -1;

    for (let shift = centerFine - fineRadius; shift <= centerFine + fineRadius; shift++) {
      const s = scoreBitShift(refFine, tgtFine, shift);
      if (s > bestFineScore) {
        bestFineScore = s;
        bestFineShift = shift;
      }
    }

    const offsetSec = Math.round(bestFineShift * fineStep * 100) / 100;
    const margin = Math.max(0, bestCoarseScore - Math.max(0, secondBestScore));
    const confidence = Math.min(1, bestFineScore * 0.8 + Math.min(0.2, margin * 2));

    return {
      offsetSec,
      confidence: Number(confidence.toFixed(2)),
      overlapScore: Number(bestFineScore.toFixed(2))
    };
  }

  /**
   * Detects if Act 1 (before ~4m30s) has a different offset than the main body
   * (e.g. intro/sponsor bumper differences).
   */
  function syncWithSplitCheck(refCues, tgtCues) {
    const global = findBestOffset(refCues, tgtCues, { maxShiftSec: 45 });
    if (global.confidence < 0.28) {
      return { ...global, splitApplied: false, cues: tgtCues };
    }

    const splitTime = 270;
    const refEarly = refCues.filter((c) => c.end <= splitTime);
    const tgtEarly = tgtCues.filter((c) => c.end <= splitTime + 30);
    const refMain = refCues.filter((c) => c.start >= splitTime);
    const tgtMain = tgtCues.filter((c) => c.start >= splitTime - 30);

    if (refEarly.length >= 8 && tgtEarly.length >= 8 && refMain.length >= 20 && tgtMain.length >= 20) {
      const earlyRes = findBestOffset(refEarly, tgtEarly, { maxShiftSec: 30 });
      const mainRes = findBestOffset(refMain, tgtMain, { maxShiftSec: 45 });
      const diff = Math.abs(earlyRes.offsetSec - mainRes.offsetSec);

      if (diff >= 0.6 && earlyRes.confidence >= 0.42 && mainRes.confidence >= 0.45) {
        const deltaEarly = earlyRes.offsetSec - mainRes.offsetSec;
        const adjusted = tgtCues.map((c) => {
          if (c.end <= splitTime) {
            return { ...c, start: Math.max(0, c.start + deltaEarly), end: Math.max(0.1, c.end + deltaEarly) };
          }
          return c;
        });
        return {
          offsetSec: mainRes.offsetSec,
          confidence: Math.min(earlyRes.confidence, mainRes.confidence),
          splitApplied: true,
          earlyOffsetSec: earlyRes.offsetSec,
          cues: adjusted
        };
      }
    }

    return { ...global, splitApplied: false, cues: tgtCues };
  }

  window.CRPlusSync = {
    findBestOffset,
    syncWithSplitCheck
  };
})();
