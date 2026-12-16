# Apify base image with Node.js 22.
FROM apify/actor-node:22

# Install production dependencies first so this layer is cached between builds.
COPY --chown=myuser package*.json ./
RUN npm --quiet set progress=false \
 && npm install --omit=dev --omit=optional --no-audit --no-fund \
 && echo "Installed packages:" && (npm list --omit=dev --all || true) \
 && echo "Node.js version:" && node --version

COPY --chown=myuser . ./

CMD ["npm", "start", "--silent"]
