(function () {
  const BASE = 'https://danielnuredo-glitch.github.io/vereadores-stm';
  const containers = document.querySelectorAll('[data-vstm-widget]');
  const iframes = [];

  containers.forEach((el) => {
    if (el.dataset.vstmMounted) return;
    el.dataset.vstmMounted = '1';
    const destino = el.getAttribute('data-destino') || 'https://www.danielnufi.com.br/p/vereadores-em-dados.html';
    const iframe = document.createElement('iframe');
    iframe.src = `${BASE}/widget.html?destino=${encodeURIComponent(destino)}`;
    iframe.style.width = '100%';
    iframe.style.height = '290px';
    iframe.style.border = '0';
    iframe.style.borderRadius = '12px';
    iframe.style.display = 'block';
    iframe.style.overflow = 'hidden';
    iframe.setAttribute('loading', 'lazy');
    iframe.setAttribute('title', 'Vereadores em Dados • Santarém-PA');
    el.innerHTML = '';
    el.appendChild(iframe);
    iframes.push(iframe);
  });

  window.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'vstm-widget-height') return;
    iframes.forEach((frame) => {
      if (frame.contentWindow === e.source && Number(e.data.height) > 100) {
        frame.style.height = `${Math.ceil(Number(e.data.height)) + 4}px`;
      }
    });
  });
})();
