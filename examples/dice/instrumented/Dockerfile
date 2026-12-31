FROM node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e

WORKDIR /usr/src/app

COPY package.json tsconfig.json ./
RUN npm install --package-lock=false

COPY *.ts ./
RUN npx tsc

EXPOSE 8080
CMD ["node", "--import", "./build/instrumentation.js", "build/app.js"]
