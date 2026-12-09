module.exports = {
  apps: [
    {
      name: 'wa-uno-bot',
      script: 'dist/index.js',
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '300M',
      autorestart: true,
      exp_backoff_restart_delay: 2000,
      max_restarts: 15,
      min_uptime: '15s',
      kill_timeout: 5000,
      watch: false,
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
