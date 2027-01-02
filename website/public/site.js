const copy = document.querySelector('.copy');
const statusLine = document.querySelector('[role=status]');
let timeout;
copy.addEventListener('click', async () => {
  const command = copy.querySelector('code').textContent;
  try {
    await navigator.clipboard.writeText(command);
    statusLine.textContent = 'Command copied';
  } catch {
    statusLine.textContent = 'Copy manually: ' + command;
  }
  clearTimeout(timeout);
  timeout = setTimeout(() => {
    statusLine.textContent = '';
  }, 4000);
});

const descriptions = {
  overview: 'Studio overview showing hourly sign-ins and service health',
  users: 'Studio user directory with synthetic accounts',
  account: 'Studio account details and session controls',
};
const views = document.querySelectorAll('[data-view]');
const screenshot = document.querySelector('figure img');
for (const button of views) {
  button.addEventListener('click', () => {
    for (const item of views)
      item.setAttribute('aria-pressed', String(item === button));
    const view = button.dataset.view;
    screenshot.src = '/studio-' + view + '.png';
    screenshot.alt = descriptions[view];
    screenshot.parentElement.href = screenshot.src;
    document.querySelector('figcaption').textContent =
      button.textContent + ' · Synthetic data · Open image for full size';
  });
}
