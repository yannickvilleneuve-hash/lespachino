// Processus Google Ads — fichier SÉPARÉ et facultatif: `pm2 start
// ecosystem.config.cjs` ne le démarre jamais.
//
//   pnpm catalog:build && pm2 start ecosystem.google-ads.config.cjs
//
// Avec GOOGLE_ADS_MODE absent ou "off", il reste au repos sans rien contacter.
// ARRÊTER ce processus n'arrête PAS les dépenses: voir docs/google-ads.md.
module.exports = {
  apps: [
    {
      name: "pacman-google-ads",
      script: "worker/dist/worker/google-ads.js",
      args: "loop",
      cwd: "/home/hino1/pacman",
      interpreter: "node",
      node_args: "--env-file=.env.local",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      max_restarts: 10,
      restart_delay: 30000,
      kill_timeout: 60000,
      max_memory_restart: "384M",
      env: {
        NODE_ENV: "production",
        PATH: "/home/hino1/.npm-global/bin:/usr/local/bin:/usr/bin:/bin",
      },
      error_file: "/home/hino1/.pm2/logs/pacman-google-ads-error.log",
      out_file: "/home/hino1/.pm2/logs/pacman-google-ads-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss",
    },
  ],
};
