import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeReadingSheets} from '../webapp/reader-layout.mjs';

test('a change in page capacity keeps the passage, including after a backward turn', t => {
  let resize, disconnected = false;
  const previous = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe() {}
    disconnect() { disconnected = true; }
  };
  t.after(() => {
    if (previous) globalThis.ResizeObserver = previous;
    else delete globalThis.ResizeObserver;
  });
  const frame = {clientWidth:320, clientHeight:600, isConnected:true, scrollLeft:0};
  let capacity = 200;
  const length = 870;
  const columns = {
    style:{},
    get scrollWidth() { return Math.ceil(length / capacity) * frame.clientWidth; },
    getBoundingClientRect:()=>({left:-frame.scrollLeft})
  };
  const index = {
    length,
    rectAt:offset=>({left:Math.floor(offset / capacity)*frame.clientWidth-frame.scrollLeft}),
    firstWhere:predicate=>Array.from({length}, (_,i)=>i).find(predicate)
  };
  const sheets = makeReadingSheets(frame,columns,index,()=>{});
  sheets.show(4);
  sheets.show(3);
  assert.deepEqual(sheets.position,{screen:3,count:5,offset:600});
  capacity = 155; frame.clientWidth = 390; resize();
  assert.equal(sheets.position.offset,600);
  assert.equal(sheets.position.screen,3);
  assert.equal(frame.scrollLeft,1170);
  sheets.seek(725);
  assert.equal(sheets.position.screen,4);
  sheets.destroy(); assert.equal(disconnected,true);
});
