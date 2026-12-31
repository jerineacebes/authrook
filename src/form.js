const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const form = document.querySelector('form');
const button = form.querySelector('button');
const statusText = document.querySelector('[role=status]');
if (!token) statusText.textContent = 'Open the link in your email.';
button.disabled = !token;
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch(location.pathname, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password: form.querySelector('input').value }),
    });
    if (!response.ok) throw new Error((await response.json()).message);
    form.reset();
    form.hidden = true;
    statusText.textContent = 'Password saved. Return to your application to sign in.';
  } catch (error) {
    statusText.textContent = error.message || 'Try again later.';
    button.disabled = false;
  }
});
