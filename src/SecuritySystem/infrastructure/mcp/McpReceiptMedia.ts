// Same MIME/signature checks previously used by the MCP purchase boundary.
// This validates the declared file format, not the full document structure.
export function matchesMcpReceiptMedia(
  type: string,
  header: Uint8Array
): boolean {
  const bytes = Buffer.from(header)
  return type === "application/pdf"
    ? bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))
    : type === "image/jpeg"
      ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : type === "image/png"
        ? bytes
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : type === "image/webp"
          ? bytes.toString("ascii", 0, 4) === "RIFF" &&
            bytes.toString("ascii", 8, 12) === "WEBP"
          : false
}
