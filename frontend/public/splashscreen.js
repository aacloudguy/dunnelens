// Splash stage list (Phase 4.4). The Rust supervisor calls window.__dlSplash.set(stage, state) with
// stage in prepare|engine|library|open and state in waiting|active|done|error; it replays every stage
// when this page finishes loading, so a late load loses nothing. Status is always words plus a mark,
// never colour alone.
(function () {
  var WORDS = { waiting: 'Waiting', active: 'Working…', done: 'Done', error: 'Failed' };
  var CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
  var CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function render(li) {
    var state = li.getAttribute('data-state');
    var mark = li.querySelector('.mark');
    mark.innerHTML = state === 'done' ? CHECK : state === 'error' ? CROSS : state === 'active' ? '<span class="ring"></span>' : '<span class="dot"></span>';
    li.querySelector('.state').textContent = WORDS[state] || '';
  }

  function set(stage, state) {
    if (!WORDS[state]) return;
    var li = document.querySelector('li[data-stage="' + String(stage).replace(/[^a-z]/g, '') + '"]');
    if (!li || li.getAttribute('data-state') === state) return;
    li.setAttribute('data-state', state);
    render(li);
    if (state === 'active' || state === 'error') {
      document.getElementById('announce').textContent = li.querySelector('.label').textContent + ': ' + WORDS[state];
    }
  }

  Array.prototype.forEach.call(document.querySelectorAll('#stages li'), render);
  window.__dlSplash = { set: set };
})();
