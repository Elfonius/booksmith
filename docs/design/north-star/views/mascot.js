/* views/mascot.js — Apprentice mascot helper. Product counterpart: src/screens/Mascot.tsx (same pose names, same sizes).
   BS.mascot(pose, size) -> DECORATIVE element (aria-hidden, alt=""); the meaning is always in the adjacent text. Poses: idle, thinking, speaking, reading,
   sleeping, waving. size: 'full' (64x64 art pixels) | 'bust' (top 38 rows; standing poses only — the sleeping/reading pose is drawn full size). */
(function () {
  'use strict';
  var BS = window.BS, el = BS.el;
  var POSES = ['idle', 'thinking', 'speaking', 'reading', 'sleeping', 'waving'];
  BS.mascotPoses = POSES;
  BS.mascot = function (pose, size) {
    if (POSES.indexOf(pose) < 0) pose = 'idle';
    var s = size === 'bust' && pose !== 'sleeping' && pose !== 'reading' ? 'bust' : 'full';
    return el('span.ns-mascot', { 'data-pose': pose, 'data-size': s, 'data-breathe': 'true', 'aria-hidden': 'true' },
      el('img', { src: '../identity/art-v2/mascot/mascot-' + pose + '.png', alt: '', draggable: 'false', width: '64', height: '64' }));
  };
})();
