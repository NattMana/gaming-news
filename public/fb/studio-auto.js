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
    if (!msg || msg.type !== 'SET_GAMING_HERO_IMAGE') return;
    applyDataUrlToStudio(msg.dataUrl, Boolean(msg.onlyIfEmpty));
  });

  // Allow pasting a screenshot directly onto the Graphic Studio canvas via Ctrl+V
  window.addEventListener('paste', function (event) {
    const items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image/') === 0) {
        const file = items[i].getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = function () {
          if (typeof reader.result === 'string') {
            applyDataUrlToStudio(reader.result, false);
          }
        };
        reader.readAsDataURL(file);
        break;
      }
    }
  });

  if (window.parent !== window) {
    window.parent.postMessage(
      {
        type: 'GAMING_STUDIO_READY',
        hasExistingImage: Boolean(state.image),
      },
      window.location.origin,
    );
  }
})();
