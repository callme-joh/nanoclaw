module.exports = {
  apps: [
    {
      name: 'nanoclaw',
      script: 'dist/index.js',
      cwd: '/Users/callmejoh/nanoclaw',
      interpreter: '/usr/local/bin/node',
      env: {
        NODE_ENV: 'production',
        PATH: '/Users/callmejoh/.local/bin:/usr/local/bin:/usr/bin:/bin',
        HOME: '/Users/callmejoh',
      },
      // pino-pretty uses worker threads — disable pm2's ipc to avoid conflicts
      exp_backoff_restart_delay: 3000,
      max_restarts: 10,
      min_uptime: '10s',
      error_file: '/Users/callmejoh/nanoclaw/logs/pm2-error.log',
      out_file: '/Users/callmejoh/nanoclaw/logs/pm2-out.log',
      merge_logs: true,
      time: true,
    },
  ],
};
