/**
 * Saves the session report straight to a PDF file — no print dialog.
 *
 * The report is drawn by the browser (so Urdu names, emoji and the logo look exactly like on screen),
 * captured with html2canvas and placed on A4 pages with jsPDF. Pages are split between table rows,
 * never through the middle of a guest. Libraries are loaded on demand and cached for offline use.
 */
const A4_W = 595.28; // pt
const A4_H = 841.89; // pt
const MARGIN_TOP_PT = 28; // pages 2+ (page 1 already has the report's own padding)
const MARGIN_BOTTOM_PT = 34; // leaves room for the page number

export function buildPdfFileName(weddingTitle, sessionLabel) {
  const slug = (str) =>
    String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9؀-ۿ]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const date = new Date().toISOString().slice(0, 10);
  return [slug(weddingTitle) || 'wedding', slug(sessionLabel), 'salami', date].filter(Boolean).join('-') + '.pdf';
}

export async function saveReportAsPdf(fileName) {
  const source = document.querySelector('[data-report-doc]');
  if (!source) throw new Error('Report is not ready yet.');

  const [{ jsPDF }, { default: html2canvas }] = await Promise.all([import('jspdf'), import('html2canvas')]);

  // Render a visible-to-layout (but off-screen) copy at A4 width
  const wrapper = document.createElement('div');
  wrapper.className = 'pdf-capture';
  wrapper.appendChild(source.cloneNode(true));
  document.body.appendChild(wrapper);

  try {
    if (document.fonts?.ready) await document.fonts.ready;
    await Promise.all(
      Array.from(wrapper.querySelectorAll('img')).map((img) =>
        img.complete ? null : new Promise((res) => ((img.onload = res), (img.onerror = res)))
      )
    );

    const scale = 2;
    const canvas = await html2canvas(wrapper, { scale, backgroundColor: '#ffffff', useCORS: true, logging: false });

    // Safe places to cut a page: the bottom edge of every row / block
    const top = wrapper.getBoundingClientRect().top;
    const cuts = Array.from(wrapper.querySelectorAll('tr, header, section, h2, .pr-cols, .pr-foot'))
      .map((el) => Math.round((el.getBoundingClientRect().bottom - top) * scale))
      .sort((a, b) => a - b);

    // Guest-list column headings, repeated at the top of every continuation page
    const thead = wrapper.querySelector('.pr-list thead');
    const headRect = thead?.getBoundingClientRect();
    const headY0 = headRect ? Math.round((headRect.top - top) * scale) : 0;
    const headY1 = headRect ? Math.round((headRect.bottom - top) * scale) : 0;
    const headH = headY1 - headY0;

    const pxPerPt = canvas.width / A4_W;
    const pageHpx = A4_H * pxPerPt;
    const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });

    const slices = [];
    let start = 0;
    while (start < canvas.height - 2) {
      const repeatHead = slices.length > 0 && headH > 0 && start >= headY1;
      const usable =
        pageHpx -
        (slices.length === 0 ? 0 : MARGIN_TOP_PT * pxPerPt) -
        MARGIN_BOTTOM_PT * pxPerPt -
        (repeatHead ? headH : 0);
      const limit = start + usable;
      let end;
      if (limit >= canvas.height) {
        end = canvas.height;
      } else {
        const fit = cuts.filter((c) => c > start + 10 && c <= limit);
        end = fit.length ? fit[fit.length - 1] : Math.floor(limit);
      }
      slices.push([start, end, repeatHead]);
      start = end;
    }

    slices.forEach(([y0, y1, repeatHead], i) => {
      const bodyH = y1 - y0;
      const offset = repeatHead ? headH : 0;
      const h = bodyH + offset;
      const page = document.createElement('canvas');
      page.width = canvas.width;
      page.height = h;
      const ctx = page.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, page.width, h);
      if (repeatHead) ctx.drawImage(canvas, 0, headY0, canvas.width, headH, 0, 0, canvas.width, headH);
      ctx.drawImage(canvas, 0, y0, canvas.width, bodyH, 0, offset, canvas.width, bodyH);

      if (i > 0) pdf.addPage();
      const yPt = i === 0 ? 0 : MARGIN_TOP_PT;
      pdf.addImage(page.toDataURL('image/jpeg', 0.9), 'JPEG', 0, yPt, A4_W, h / pxPerPt, undefined, 'FAST');

      if (slices.length > 1) {
        pdf.setFontSize(8);
        pdf.setTextColor(140);
        pdf.text(`Page ${i + 1} of ${slices.length}`, A4_W / 2, A4_H - 16, { align: 'center' });
      }
    });

    pdf.setProperties({ title: fileName.replace(/\.pdf$/, ''), creator: 'Salami app' });
    pdf.save(fileName);
    return { pages: slices.length };
  } finally {
    wrapper.remove();
  }
}
