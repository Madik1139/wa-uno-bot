module.exports = {
  apps: [
    {
      name: 'wa-uno-bot',
      script: 'dist/index.js',
      max_memory_restart: '300M',
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
