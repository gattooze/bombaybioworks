# Build from hivemind/:  docker build -f mailer/Dockerfile -t hivemind-mailer .
FROM node:20-slim
WORKDIR /app
COPY mailer/package.json mailer/package-lock.json ./
RUN npm ci --omit=dev
COPY ontology ./ontology
COPY mailer/src ./mailer/src
ENV NODE_ENV=production
USER node
CMD ["node", "mailer/src/http.js"]
