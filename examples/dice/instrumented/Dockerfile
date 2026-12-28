FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33

WORKDIR /usr/src/app

COPY package.json tsconfig.json ./
RUN npm install --package-lock=false

COPY *.ts ./
RUN npx tsc

EXPOSE 8080
CMD ["node", "--import", "./build/instrumentation.js", "build/app.js"]
