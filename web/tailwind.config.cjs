const path = require('node:path');
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
module.exports = {
  content: [path.join(__dirname, 'index.html'), path.join(__dirname, 'src/**/*.{ts,tsx}')],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        bg: v('bg'),
        side: v('side'),
        panel: v('panel'),
        panel2: v('panel2'),
        field: v('field'),
        line: v('line'),
        fg: v('fg'),
        muted: v('muted'),
        accent: v('accent'),
        accent2: v('accent2'),
        ok: v('ok'),
        warn: v('warn'),
        bad: v('bad')
      },
      fontFamily: { sans: ['Vazirmatn', 'system-ui', 'Segoe UI', 'Tahoma', 'sans-serif'] },
      borderRadius: { xl2: '16px' },
      keyframes: {
        fadeIn: { from: { opacity: 0, transform: 'translateY(4px)' }, to: { opacity: 1, transform: 'none' } },
        pop: { from: { opacity: 0, transform: 'scale(.97)' }, to: { opacity: 1, transform: 'none' } }
      },
      animation: { fadeIn: 'fadeIn .25s ease-out', pop: 'pop .18s ease-out' }
    }
  },
  plugins: []
};
