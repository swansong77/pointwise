/* The offline page's script, kept in its own file so the Content-Security-Policy needs no inline scripts (security M-3). */
(function () {
  document.getElementById('retry').addEventListener('click', function () { location.reload(); });
  function text(tag, cls, value) { var e = document.createElement(tag); if (cls) e.className = cls; e.textContent = value; return e; }
  function show(sheet) {
    if (!sheet || !Array.isArray(sheet.rows) || !sheet.rows.length) { document.getElementById('none').hidden = false; return; }
    var ul = document.getElementById('rows');
    sheet.rows.forEach(function (r) {
      var li = document.createElement('li');
      if (r.sub) li.className = 'sub';
      var left = document.createElement('div');
      left.appendChild(text('div', 'cat', r.category));
      left.appendChild(text('div', 'card', r.card || 'No card yet'));
      li.appendChild(left);
      if (r.rate) li.appendChild(text('div', 'rate', r.rate));
      ul.appendChild(li);
    });
    if (sheet.savedAt) document.getElementById('saved').textContent = 'Saved ' + new Date(sheet.savedAt).toLocaleString() + '. Rates may have changed since.';
    document.getElementById('sheet').hidden = false;
  }
  if (!('caches' in window)) { show(null); return; }
  caches.open('pw-private-v1')
    .then(function (c) { return c.match('/__pw/offline-sheet.json'); })
    .then(function (r) { return r ? r.json() : null; })
    .then(show, function () { show(null); });
})();
