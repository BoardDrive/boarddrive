import { PDFDocument, degrees, PDFName, PDFArray, PDFRef } from "pdf-lib";

/**
 * Normalize PDF page rotations by baking /Rotate metadata into the content stream.
 * For any page with non-zero /Rotate, this applies a CTM transform to the content,
 * swaps MediaBox dimensions as needed, and sets /Rotate to 0.
 *
 * This ensures the PDF displays correctly in all viewers without relying on
 * /Rotate metadata support.
 */
export async function normalizePdfRotation(
  pdfBuffer: Buffer
): Promise<{ buffer: Buffer; rotationsFixed: number }> {
  const doc = await PDFDocument.load(pdfBuffer);
  const pages = doc.getPages();

  const needsFix = pages.some((p) => p.getRotation().angle !== 0);
  if (!needsFix) {
    return { buffer: pdfBuffer, rotationsFixed: 0 };
  }

  let rotationsFixed = 0;

  for (const page of pages) {
    const rot = page.getRotation().angle;
    if (rot === 0) continue;

    const { width, height } = page.getSize();
    let ctm: string;
    let newW: number;
    let newH: number;

    if (rot === 90) {
      // 90° CW: (x,y) -> (y, W-x)
      ctm = `0 -1 1 0 0 ${width} cm`;
      newW = height;
      newH = width;
    } else if (rot === 180) {
      // 180°: (x,y) -> (W-x, H-y)
      ctm = `-1 0 0 -1 ${width} ${height} cm`;
      newW = width;
      newH = height;
    } else if (rot === 270) {
      // 270° CW: (x,y) -> (H-y, x)
      ctm = `0 1 -1 0 ${height} 0 cm`;
      newW = height;
      newH = width;
    } else {
      continue;
    }

    const context = doc.context;
    const existingContents = page.node.get(PDFName.of("Contents"));

    // Wrap existing content in q...Q with our CTM prepended
    const prefixStream = context.stream(`q ${ctm}\n`, {});
    const prefixRef = context.register(prefixStream);
    const suffixStream = context.stream("\nQ", {});
    const suffixRef = context.register(suffixStream);

    const contentRefs: PDFRef[] = [];
    if (existingContents instanceof PDFArray) {
      for (let j = 0; j < existingContents.size(); j++) {
        contentRefs.push(existingContents.get(j) as PDFRef);
      }
    } else if (existingContents) {
      contentRefs.push(existingContents as PDFRef);
    }

    page.node.set(
      PDFName.of("Contents"),
      context.obj([prefixRef, ...contentRefs, suffixRef] as PDFRef[])
    );
    page.node.set(
      PDFName.of("MediaBox"),
      context.obj([0, 0, newW, newH])
    );
    page.node.delete(PDFName.of("CropBox"));
    page.setRotation(degrees(0));

    rotationsFixed++;
  }

  const saved = await doc.save();
  return { buffer: Buffer.from(saved), rotationsFixed };
}
