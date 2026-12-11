const { renderModule } = require('./scripts/render-module');
const { imageDownloadData } = require('./scripts/image-download-config');
const express = require('express');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const dotenv = require('dotenv');
const { load } = require('cheerio');
const app = express();
app.use(require('./viewer-query'));
require('./scripts/iiif-download').registerIIIFDownload(app, 'munch');

dotenv.config({ path: './.env.local' });

const projectName = process.env.PROJECT || 'default';
const munchAuthEnabled = process.env.MUNCH_AUTH_ENABLED === 'true';
const munchApiOrigin = process.env.MUNCH_API_ORIGIN || 'https://munch.dh.gu.se';
const sessionUrl = `${munchApiOrigin}/api/auth/me/`;
const munchPhotoTileSource = 'https://data.dh.gu.se/munch/static/munch/iiif/SolenMedium-v3.dzi';
const imageApiBaseUrl = `${munchApiOrigin}/api/painting-images/`;
const inscriptionAdminUrl = 'https://munch.dh.gu.se/admin/munch/visualannotation/add/';
const apiCache = new Map();
const apiCacheTtlMs = 60 * 1000;
const apiCacheMaxEntries = 100;
const annotationPageLimit = 20;

const configPath = path.join(__dirname, 'viewer', 'projects', projectName, 'config.js');
let config;
try {
  config = require(configPath);
} catch (error) {
  console.error(`failed to load config for project ${projectName}:`, error);
  process.exit(1);
}

app.get([
  '/viewer/modules/iiif/iiif.html',
  '/viewer/projects/munch/metadata/metadata.html',
  '/viewer/projects/munch/footer.html'
], async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (!munchAuthEnabled) {
    res.locals.showAnnotations = true;
    return next();
  }

  const sessionCookie = req.get('Cookie')?.match(/(?:^|;\s*)(sessionid=[^;]+)/)?.[1];
  if (!sessionCookie) return next();

  const { data: user } = await axios.get(sessionUrl, {
    headers: { Cookie: sessionCookie },
    maxRedirects: 0,
    timeout: 3000
  }).catch(() => ({}));
  res.locals.showAnnotations = (user?.signedIn ?? (user?.id != null && typeof user.username === 'string')) === true;
  next();
});

function renderAnnotationUi(html, showAnnotations) {
  if (showAnnotations) return html;
  const $ = load(html);
  $('[data-annotation-only]').remove();
  return $.html();
}

async function getCachedApiJson(url) {
  const cached = apiCache.get(url);
  const now = Date.now();

  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const { data } = await axios.get(url);
  apiCache.set(url, { data, expiresAt: now + apiCacheTtlMs });

  if (apiCache.size > apiCacheMaxEntries) {
    apiCache.delete(apiCache.keys().next().value);
  }

  return data;
}

async function fetchAllPaginatedResults(url) {
  const results = [];
  let nextUrl = url;

  while (nextUrl) {
    const data = await getCachedApiJson(nextUrl);
    results.push(...(data.results || []));
    nextUrl = data.next;
  }

  return results;
}

function getNextPageNumber(nextUrl) {
  if (!nextUrl) {
    return null;
  }

  try {
    const params = new URL(nextUrl, munchApiOrigin).searchParams;
    const offset = Number(params.get('offset'));
    const limit = Number(params.get('limit')) || annotationPageLimit;
    return Number.isFinite(offset)
      ? Math.floor(offset / limit) + 1
      : null;
  } catch (error) {
    return null;
  }
}

app.get('/viewer/modules/iiif/iiif.html', async (req, res) => {
  const fullQuery = req.query.q;
  const queryName = fullQuery ? fullQuery.split('/')[0] : '';
  const queryType = fullQuery ? fullQuery.split('/')[1] : '';

  if (!queryName || !queryType) {
    return res.status(400).send('Query parameter is missing or incorrect');
  }

  try {
    const encodedQueryName = encodeURIComponent(queryName);
    const panelResponse = await axios
      .get(`${munchApiOrigin}/api/panel/?title=${encodedQueryName}&depth=2`)
      .catch(() => ({ data: { results: [] } }));
    const painting = panelResponse.data.results[0] || {};
    const coordinateWidthCm = Number(painting.width) || 0;
    const coordinateHeightCm = Number(painting.height) || 0;
    const displayCoordinateTool = Boolean(config.enableCoordinateTool && coordinateWidthCm && coordinateHeightCm);

    const imageApi = `${imageApiBaseUrl}?panel=${encodedQueryName}`;
    const imagesResponse = await axios.get(imageApi).catch(error => {
      if (queryType !== 'iiif' && queryType !== 'photo') throw error;
      console.error('Could not load photo download metadata:', error.message);
      return { data: { results: [] } };
    });
    const images = imagesResponse.data.results || [];

    let selectedImages;
    let tileSources;
    let sequenceEnabled = false;
    if (queryType === 'iiif' || queryType === 'photo') {
      selectedImages = [images.find(image => image.image_type === 'orthophoto' && /\/[^/]*Medium[^/]*$/i.test(image.file))];
      tileSources = munchPhotoTileSource;
    } else if (queryType === 'topography') {
      selectedImages = images
        .filter(image => image.image_type === 'topographical')
        .sort((a, b) => a.sort_order - b.sort_order);
      if (!selectedImages.length) {
        return res.status(404).send('No attached topography images found.');
      }
      tileSources = selectedImages.map(image => `${image.iiif_file}/info.json`);
      sequenceEnabled = tileSources.length > 1;
    } else {
      return res.status(400).send('Invalid type specified in query');
    }

    const showAnnotations = res.locals.showAnnotations === true;
    const annotationDownloadApi = showAnnotations ? `${munchApiOrigin}/api/annotation/?panel=${encodedQueryName}` : '';
    await renderModule(res, 'iiif', {
      tileSources,
      sequenceEnabled,
      downloads: imageDownloadData(imageApiBaseUrl, selectedImages, annotationDownloadApi),
      coordinateToolEnabled: displayCoordinateTool,
      coordinateWidth: coordinateWidthCm,
      coordinateHeight: coordinateHeightCm,
      coordinateUnit: 'cm',
      ...(showAnnotations && {
        annotationPath: `/viewer/modules/iiif/annotation?q=${encodedQueryName}`,
        annotationEditorUrl: inscriptionAdminUrl,
        displayInscriptions: Boolean(config.enableIIIFAnnotations),
        pagedAnnotationLoading: Boolean(config.enablePagedAnnotationLoading),
        displayAnnotationFocus: Boolean(config.enableAnnotationFocus),
        annotationCanvasThreshold: Number(painting.interactive_annotations) || 150,
        annotationTools: {
          rectangle: Boolean(config.enableRectangleTool),
          polygon: Boolean(config.enablePolygonTool),
          line: Boolean(config.enableLineTool),
          point: Boolean(config.enablePointTool)
        }
      })
    });
  } catch (error) {
    console.error(error);
    res.status(500).send('Internal Server Error');
  }
});

app.get('/viewer/modules/iiif/annotation', async (req, res) => {
  const title = req.query.q;

  if (!title) {
    return res.status(400).json({ error: 'Query parameter not found!' });
  }

  try {
    const params = new URLSearchParams();
    params.set('panel', title);
    params.set('category', req.query.category || 'all');
    params.set('tags', req.query.tag || req.query.tags || 'all');

    if (req.query.annotation_year && req.query.annotation_year !== 'all') {
      params.set('annotation_year', req.query.annotation_year);
    }

    const page = Number.parseInt(req.query.page, 10);
    const shouldReturnPage = Number.isInteger(page) && page > 0 && req.query.count !== '1';

    if (shouldReturnPage) {
      params.set('limit', String(annotationPageLimit));
      params.set('offset', String((page - 1) * annotationPageLimit));
    }

    const annotationUrl = `${munchApiOrigin}/api/annotation/?${params.toString()}`;

    if (req.query.count === '1') {
      const data = await getCachedApiJson(annotationUrl);
      return res.json({ count: data.count || 0 });
    }

    if (shouldReturnPage) {
      const data = await getCachedApiJson(annotationUrl);
      const nextPage = getNextPageNumber(data.next);
      return res.json({
        count: data.count || 0,
        page,
        nextPage,
        results: data.results || []
      });
    }

    res.json(await fetchAllPaginatedResults(annotationUrl));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Could not load annotations' });
  }
});

app.get('/viewer/modules/iiif/visual-annotation-detail', async (req, res) => {
  const id = req.query.id;

  if (!id) {
    return res.status(400).json({ error: 'Annotation ID not found' });
  }

  try {
    const { data } = await axios.get(`${munchApiOrigin}/api/visual-annotations/?id=${encodeURIComponent(id)}&depth=2`);
    res.json(data.results?.[0] || null);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error loading annotation details' });
  }
});

app.get('/viewer/projects/munch/documents', async (req, res) => {
  const title = req.query.q;

  if (!title) {
    return res.status(400).json({ error: 'query parameter missing' });
  }

  try {
    const params = new URLSearchParams();
    params.set('panel', title);

    if (req.query.year && req.query.year !== 'all') {
      params.set('year', req.query.year);
    }

    const { data } = await axios.get(`${munchApiOrigin}/api/documents/?${params.toString()}`);
    res.json(data.results || []);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error loading documents' });
  }
});

app.get('/viewer/modules/mesh/mesh.html', async (req, res) => {
  const fullQuery = req.query.q;
  const queryName = fullQuery ? fullQuery.split('/')[0] : '';

  if (!queryName) {
    return res.status(400).send('Query parameter is missing');
  }

  try {
    const encodedQueryName = encodeURIComponent(queryName);
    const { data } = await axios.get(`${munchApiOrigin}/api/meshes/?panel=${encodedQueryName}`);
    const mesh = (data.results || []).find(item => item.published !== false) || {};
    const meshUrl = mesh.mesh_url;

    if (!meshUrl) {
      return res.status(404).send('No mesh found');
    }

    const parseStartValue = (value, fallback = 0.0) => {
      const numericValue = Number(value);
      return Number.isFinite(numericValue) ? numericValue : fallback;
    };

    const hasApiStartPosition = [
      mesh.start_position_phi,
      mesh.start_position_theta,
      mesh.start_position_panX,
      mesh.start_position_panY,
      mesh.start_position_panZ,
      mesh.start_position_zoom,
      mesh.start_position_rotation
    ].some(value => {
      const numericValue = Number(value);
      return Number.isFinite(numericValue) && numericValue !== 0.0;
    });

    const baseModelPhi = hasApiStartPosition ? parseStartValue(mesh.start_position_phi) : 0.0;
    const baseModelTheta = hasApiStartPosition ? parseStartValue(mesh.start_position_theta) : 0.0;
    const cameraStartPan = hasApiStartPosition
      ? [
        parseStartValue(mesh.start_position_panX),
        parseStartValue(mesh.start_position_panY),
        parseStartValue(mesh.start_position_panZ)
      ]
      : [0.0, 0.0, 0.0];
    const cameraStartDistance = hasApiStartPosition ? parseStartValue(mesh.start_position_zoom, 1.5) : 1.5;
    const baseModelRotation = hasApiStartPosition ? parseStartValue(mesh.start_position_rotation) : 0.0;
    const cameraStartState = [0.0, 0.0, cameraStartPan[0], cameraStartPan[1], cameraStartPan[2], cameraStartDistance];

    await renderModule(res, 'mesh', {
      meshUrl,
      baseModelPhi,
      baseModelTheta,
      cameraStartDistance,
      cameraStartPan,
      cameraStartState,
      baseModelRotation,
      downloadUrl: meshUrl
    });
  } catch (error) {
    console.error(error);
    res.status(500).send('Internal Server Error');
  }
});

app.get('/viewer/projects/:projectName/metadata/metadata.html', async (req, res) => {
  const { projectName } = req.params;
  const fullQuery = req.query.q;
  const queryName = fullQuery ? fullQuery.split('/')[0] : '';

  if (!queryName) {
    return res.status(400).send('Query parameter is missing');
  }

  const encodedQueryName = encodeURIComponent(queryName);
  const metadataPath = path.join(__dirname, 'viewer', 'projects', projectName, 'metadata', 'metadata.html');

  try {
    const showAnnotations = projectName !== 'munch' || res.locals.showAnnotations === true;
    const sessionControl = showAnnotations
      ? '<button class="session-control" id="sign-out-button" type="button">Sign out</button>'
      : '<a class="session-control" id="sign-in-link" href="/admin/login/" target="_top">Sign in</a>';
    const [htmlData, panel, ...filters] = await Promise.all([
      fs.promises.readFile(metadataPath, 'utf8'),
      axios.get(`${munchApiOrigin}/api/panel/?title=${encodedQueryName}&depth=2`),
      ...(showAnnotations ? ['annotation-categories', 'tags', 'years'].map(filter =>
        axios.get(`${munchApiOrigin}/api/${filter}/?panel=${encodedQueryName}`)
      ) : [])
    ]);
    const [categories = [], tags = [], years = []] = filters.map(response => response.data.results);
    const painting = panel.data.results[0] || {};
    const formatDimensions = (width, height) => {
      if (!width || !height) {
        return '';
      }

      return `${Number(width)} cm x ${Number(height)} cm`;
    };
    const artist = painting.artist?.name || '';
    const dimensions = formatDimensions(painting.width, painting.height);
    const techniques = (painting.techniques || []).map(technique => technique.name).join(', ');
    const materials = (painting.materials || []).map(material => material.name).join(', ');
    const yearFilters = years
      .map(year => `<button class="filter-button" type="button" data-filter-value="${year.id}">${year.year}</button>`)
      .join('');
    const categoryFilters = categories
      .map(category => `<button class="filter-button" type="button" data-filter-value="${category.id}"><span class="filter-swatch" style="background-color: ${category.color};"></span>${category.name}</button>`)
      .join('');
    const tagFilters = tags
      .map(tag => `<button class="filter-button" type="button" data-filter-value="${tag.id}">${tag.text}</button>`)
      .join('');
    const modifiedHtml = htmlData
      .replace('PLACEHOLDER_SESSION_CONTROL', munchAuthEnabled ? sessionControl : '')
      .replace('PLACEHOLDER_TITLE', painting.title || '')
      .replace('PLACEHOLDER_ARTIST', artist)
      .replace('PLACEHOLDER_YEAR', painting.creation_year || '')
      .replace('PLACEHOLDER_DIMENSIONS', dimensions)
      .replace('PLACEHOLDER_TECHNIQUE', techniques)
      .replace('PLACEHOLDER_SUPPORT', materials)
      .replace('PLACEHOLDER_DESCRIPTION', painting.description || '')
      .replace('PLACEHOLDER_YEAR_FILTERS', yearFilters)
      .replace('PLACEHOLDER_CATEGORY_FILTERS', categoryFilters)
      .replace('PLACEHOLDER_TAG_FILTERS', tagFilters);

    res.send(renderAnnotationUi(modifiedHtml, showAnnotations));
  } catch (error) {
    console.error(error);
    res.status(500).send('Internal Server Error');
  }
});

app.get('/viewer/projects/munch/footer.html', (req, res, next) => {
  const footerPath = path.join(__dirname, 'viewer', 'projects', 'munch', 'footer.html');
  fs.promises.readFile(footerPath, 'utf8')
    .then(html => res.send(renderAnnotationUi(html, res.locals.showAnnotations)))
    .catch(next);
});

app.use('/viewer/modules/mesh', express.static(path.join(__dirname, 'viewer', 'modules', 'mesh')));
app.use('/viewer/modules/pointcloud', express.static(path.join(__dirname, 'viewer', 'modules', 'pointcloud')));
app.use('/viewer/modules/iiif', express.static(path.join(__dirname, 'viewer', 'modules', 'iiif')));
app.use('/viewer/shared', express.static(path.join(__dirname, 'viewer', 'shared')));
app.use('/viewer/projects', express.static(path.join(__dirname, 'viewer', 'projects')));
app.use('/viewer/locales', express.static(path.join(__dirname, 'viewer', 'locales')));
app.use('/viewer/libs', express.static(path.join(__dirname, 'viewer', 'libs')));

app.get('*', (req, res) => {
  const queryName = req.query.q;

  if (!queryName) {
    return res.sendFile(path.join(__dirname, 'index.html'));
  }

  const projectPath = path.join(__dirname, 'viewer', 'projects', projectName);
  const indexPath = path.join(projectPath, 'index.html');
  const envPath = path.join(projectPath, '.env');

  let matomoUrl = '';
  let matomoId = '';
  if (fs.existsSync(envPath)) {
    const projectEnv = dotenv.parse(fs.readFileSync(envPath));
    matomoUrl = projectEnv.MATOMO_URL || '';
    matomoId = projectEnv.MATOMO_ID || '';
  }

  fs.readFile(indexPath, 'utf8', (err, data) => {
    if (err) {
      console.error(err);
      return res.status(500).send('Internal Server Error');
    }

    const modifiedData = data
      .replace(/MATOMO_URL_PLACEHOLDER/g, matomoUrl)
      .replace(/MATOMO_ID_PLACEHOLDER/g, matomoId);

    res.send(modifiedData);
  });
});

const PORT = 8098;
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
