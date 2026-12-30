import assert from 'node:assert/strict'
import test from 'node:test'
import { cloneTimetableForPdf, fitCanvasToLandscapePage } from './officialTimetablePdf.js'

test('fits six and seven-class timetable captures within centered A4 landscape margins', () => {
  for (const canvasHeight of [620, 700]) {
    const placement = fitCanvasToLandscapePage(1122, canvasHeight)
    assert.ok(placement.width <= 287)
    assert.ok(placement.height <= 200)
    assert.ok(placement.x >= 5)
    assert.ok(placement.y >= 5)
    assert.equal(placement.x * 2 + placement.width, 297)
    assert.equal(placement.y * 2 + placement.height, 210)
  }
})

test('official PDF deep clone retains the CRC masthead from the rendered timetable', () => {
  let deepCopyRequested = false
  const element = {
    cloneNode(deep) {
      deepCopyRequested = deep
      return { innerHTML: '<header class="official-title-row">Branch: CSE · CRC: CSE Coordinator</header>', style: {} }
    },
  }
  const clone = cloneTimetableForPdf(element)
  assert.equal(deepCopyRequested, true)
  assert.ok(clone.innerHTML.includes('CRC: CSE Coordinator'))
  assert.equal(clone.style.width, '1122px')
})
