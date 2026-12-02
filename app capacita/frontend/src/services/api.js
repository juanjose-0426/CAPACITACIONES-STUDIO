import axios from 'axios';

export const API_BASE_URL =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV
    ? `${window.location.protocol}//${window.location.hostname}:5000`
    : window.location.origin);

const api = axios.create({
  baseURL: `${API_BASE_URL}/api`,
});

// Interceptor para inyectar automáticamente el token JWT
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Interceptor para manejar errores globales (ej: token vencido)
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response && error.response.status === 401) {
      if (!window.location.pathname.includes('/login') && window.location.pathname !== '/') {
        localStorage.removeItem('token');
        window.location.href = '/';
      }
    }
    return Promise.reject(error);
  }
);

// Helper para resolver URLs de archivos (videos con streaming HTTP 206 y PDFs en BD o servidor)
export const getFileUrl = (urlOrPath) => {
  if (!urlOrPath) return '';
  if (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://')) {
    return urlOrPath;
  }
  if (urlOrPath.startsWith('/db-file/')) {
    return `${API_BASE_URL}/api/contents${urlOrPath}`;
  }
  if (urlOrPath.startsWith('/uploads/')) {
    const filename = urlOrPath.replace('/uploads/', '');
    return `${API_BASE_URL}/api/contents/stream/${filename}`;
  }
  return `${API_BASE_URL}${urlOrPath.startsWith('/') ? '' : '/'}${urlOrPath}`;
};

// Helper inteligente para reproducir enlaces externos (Google Drive, Dropbox, Vimeo, YouTube) o archivos directos
export const resolveMediaSource = (urlOrPath) => {
  if (!urlOrPath) return { mode: 'native', url: '', provider: 'local' };

  const raw = urlOrPath.trim();

  // Google Drive: https://drive.google.com/file/d/FILE_ID/view... o ?id=FILE_ID
  const driveFileMatch = raw.match(/drive\.google\.com\/file\/d\/([^/?#]+)/i);
  const driveIdParam = raw.match(/drive\.google\.com\/(?:open|uc)\?[^#]*id=([^&#]+)/i);
  const driveId = driveFileMatch?.[1] || driveIdParam?.[1];
  if (driveId) {
    return {
      mode: 'iframe',
      url: `https://drive.google.com/file/d/${driveId}/preview`,
      externalUrl: `https://drive.google.com/file/d/${driveId}/view`,
      provider: 'drive'
    };
  }

  // YouTube
  const ytMatch = raw.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&#?/]+)/i);
  if (ytMatch?.[1]) {
    return {
      mode: 'iframe',
      url: `https://www.youtube.com/embed/${ytMatch[1]}`,
      externalUrl: raw,
      provider: 'youtube'
    };
  }

  // Vimeo
  const vimeoMatch = raw.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
  if (vimeoMatch?.[1]) {
    return {
      mode: 'iframe',
      url: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
      externalUrl: raw,
      provider: 'vimeo'
    };
  }

  // Dropbox (?dl=0 -> ?raw=1 para streaming directo)
  if (/dropbox\.com/i.test(raw)) {
    try {
      const urlObj = new URL(raw);
      urlObj.searchParams.delete('dl');
      urlObj.searchParams.set('raw', '1');
      return {
        mode: 'native',
        url: urlObj.toString(),
        externalUrl: raw,
        provider: 'dropbox'
      };
    } catch {
      return {
        mode: 'native',
        url: raw,
        externalUrl: raw,
        provider: 'dropbox'
      };
    }
  }

  const resolved = getFileUrl(raw);
  return {
    mode: 'native',
    url: resolved,
    externalUrl: resolved,
    provider: raw.startsWith('/db-file/') ? 'database' : 'local'
  };
};

export default api;
