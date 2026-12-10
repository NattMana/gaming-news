(function () {
  function applyDataUrlToStudio(dataUrl, onlyIfEmpty) {
    if (!dataUrl || typeof dataUrl !== 'string') return;
    if (onlyIfEmpty && state.image) return;
    const im = new Image();
    im.onload = function () {
      state.iw = im.naturalWidth || im.width;
      state.ih = im.naturalHeight || im.height;
      state.image = dataUrl;
      state.zoom = 100;
      state.posX = 50;
      state.pos = 50;
      if ($('zoom')) $('zoom').value = '100';
      if ($('positionX')) $('positionX').value = '50';
      if ($('position')) $('position').value = '50';
      update();
    };
    im.src = dataUrl;
  }

  window.addEventListener('message', function (event) {
    if (window.parent === window || event.source !== window.parent) return;
    if (event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.type !== 'SET_MARKET_HERO_IMAGE') return;
    applyDataUrlToStudio(msg.dataUrl, Boolean(msg.onlyIfEmpty));
  });

  if (window.parent !== window) {
    window.parent.postMessage(
      {
        type: 'MARKET_STUDIO_READY',
        hasExistingImage: Boolean(state.image),
      },
      window.location.origin,
    );
  }
})();
