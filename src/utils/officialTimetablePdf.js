import html2canvas from 'html2canvas'

function safeFilename(value) {
  return String(value || 'timetable').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'timetable'
}

export function fitCanvasToLandscapePage(canvasWidth, canvasHeight) {
  const scale = Math.min(287 / canvasWidth, 200 / canvasHeight)
  const width = canvasWidth * scale
  const height = canvasHeight * scale
  return { x: (297 - width) / 2, y: (210 - height) / 2, width, height }
}

export function cloneTimetableForPdf(element) {
  const clone = element.cloneNode(true)
  clone.style.width = '1122px'
  clone.style.minWidth = '0'
  clone.style.maxWidth = 'none'
  clone.style.height = 'auto'
  clone.style.margin = '0'
  clone.style.overflow = 'visible'
  return clone
}

async function renderTimetable(element) {
  const frame = document.createElement('div')
  const clone = cloneTimetableForPdf(element)
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;left:-12000px;top:0;width:1122px;margin:0;padding:0;background:#fff;overflow:visible;z-index:-1;'
  frame.append(clone)
  document.body.append(frame)
  try {
    await Promise.all([...clone.querySelectorAll('img')].map((image) => image.decode?.().catch(() => undefined)))
    return await html2canvas(clone, {
      backgroundColor: '#ffffff',
      scale: 2,
      useCORS: true,
      width: 1122,
      windowWidth: 1122,
      scrollX: 0,
      scrollY: 0,
    })
  } finally {
    frame.remove()
  }
}

export async function downloadOfficialTimetablePdf(elements, filename = 'timetable') {
  const pages = [...(elements || [])].filter((element) => element instanceof HTMLElement)
  if (!pages.length) throw new Error('The timetable preview is not available for PDF export.')
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true })
  for (const [index, element] of pages.entries()) {
    if (index > 0) doc.addPage('a4', 'landscape')
    const canvas = await renderTimetable(element)
    const placement = fitCanvasToLandscapePage(canvas.width, canvas.height)
    doc.addImage(canvas.toDataURL('image/png'), 'PNG', placement.x, placement.y, placement.width, placement.height, undefined, 'FAST')
  }
  doc.save(`${safeFilename(filename)}.pdf`)
}
