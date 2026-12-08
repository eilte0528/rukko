// Dark mode: follows the system until the visitor picks one with the button.
const root = document.documentElement;
const system = matchMedia('(prefers-color-scheme: dark)');
const saved = localStorage.getItem('rukko-theme');
if (saved) root.style.colorScheme = saved;

addEventListener('DOMContentLoaded', () => {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'theme' });
  const dark = () => (root.style.colorScheme || (system.matches ? 'dark' : 'light')) === 'dark';
  const label = () => {
    button.textContent = dark() ? '☀' : '☾';
    button.title = dark() ? 'Switch to light mode' : 'Switch to dark mode';
    button.setAttribute('aria-label', button.title);
  };
  button.addEventListener('click', () => {
    root.style.colorScheme = dark() ? 'light' : 'dark';
    localStorage.setItem('rukko-theme', root.style.colorScheme);
    label();
  });
  system.addEventListener('change', label);
  label();
  document.body.append(button);
});
