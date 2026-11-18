// Run once at image build: downloads the model so the server never needs the network for it.
const { join } = require('path');
const transformers = require('@huggingface/transformers');
transformers.env.cacheDir = join(__dirname, 'models');
transformers.pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8' })
  .then(embed => embed(['ready'], { pooling: 'mean', normalize: true }))
  .then(output => console.log('model ready, dimensions', output.tolist()[0].length))
  .catch(error => { console.error(error); process.exit(1); });
