// Placeholder top page until P1. Paths are built from BASE_URL (design.md §12.1).
const app = document.getElementById('app');
if (app) {
  const title = document.createElement('h1');
  title.textContent = '速読トレーニング（準備中）';
  const note = document.createElement('p');
  note.textContent = `Chrome 内蔵 AI（Gemini Nano）を使った速読訓練デモです。現在は事前検証中です。 v${__APP_VERSION__}`;
  const link = document.createElement('a');
  link.href = `${import.meta.env.BASE_URL}poc/`;
  link.textContent = 'PoC ページを開く';
  app.append(title, note, link);
}
