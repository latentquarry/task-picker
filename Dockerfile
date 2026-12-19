FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json server.js core.js theme.js index.html styles.css app.js ./

USER node
EXPOSE 3000

CMD ["node", "server.js"]
