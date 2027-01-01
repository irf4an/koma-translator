// Fixed buckets shared by the offscreen counters and the reader allowlist.
export const triggers = {
  latin: "Latin → EN", blank: "Empty EN", shortLow: "Short + low", shortOnly: "Short only", low: "Low only",
};
export const confidenceBands = {
  c0: "<50", c50: "50–69", c70: "70–77", c78: "78–81", c82: "82–89", c90: "90–100",
};
export const shadowThresholds = [90, 95, 98];
export const fallbackFields = [
  "sourceEn", "sourceAuto",
  ...shadowThresholds.flatMap(limit => ["Calls", "Failed", "Wins", "Changes", "Final", "Kept", "Flip", "Ms"]
    .map(s => "shadow" + limit + s)),
  "altFailed", "altRejected", "altRejectedMs", "altSame", "altChanged", "altEmpty",
  "altWinChanged", "altFinal", "altFinalChanged", "altFinalBubbles",
  ...[...Object.keys(triggers), ...Object.keys(confidenceBands)].flatMap(group =>
    ["Calls", "Wins", "Changes", "Kept", "Ms"].map(s => group + s)),
  ...["english", "multi", "korean"].flatMap(model => ["small", "medium", "wide"].flatMap(size =>
    [model + size, model + size + "Ms"])),
];
