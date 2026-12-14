#!/usr/bin/env node
// React and Ink select their development or production builds from NODE_ENV
// at import time. Setting it here (before the dynamic import below) keeps the
// shipped CLI on the much faster production build. Developers can opt back in
// to development warnings with NODE_ENV=development.
process.env.NODE_ENV ??= 'production';

await import('./main.js');
