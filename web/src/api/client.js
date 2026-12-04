const API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');
const TOKEN_STORAGE_KEY = 'highway_rfi_token';

export class ApiError extends Error {
  constructor(message, status, details = undefined) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export function getStoredToken() {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

let unauthorizedListener = null;
export function onUnauthorized(listener) {
  unauthorizedListener = listener;
}

export async function apiRequest(path, options = {}) {
  const { method = 'GET', body, token: explicitToken, skipAuthRedirect = false } = options;
  const token = explicitToken ?? getStoredToken();

  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined && typeof body !== 'string') {
    headers['Content-Type'] = 'application/json';
  } else if (typeof body === 'string') {
    headers['Content-Type'] = options.contentType || 'text/csv';
  }

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    if (response.status === 401 && !skipAuthRedirect && unauthorizedListener) {
      unauthorizedListener();
    }
    throw new ApiError(
      data?.error || `Request failed with status ${response.status}`,
      response.status,
      data?.details
    );
  }

  return data;
}

export const api = {
  login: (email, password) =>
    apiRequest('/auth/login', {
      method: 'POST',
      body: { email, password },
      skipAuthRedirect: true
    }),
  getMe: () => apiRequest('/me', { skipAuthRedirect: true }),

  getPackages: () => apiRequest('/packages'),
  getLayers: () => apiRequest('/layers'),
  getEngineers: () => apiRequest('/engineers'),

  getProgress: (packageId, asOf) => {
    const query = asOf ? `?asOf=${encodeURIComponent(asOf)}` : '';
    return apiRequest(`/packages/${packageId}/progress${query}`);
  },
  getStripView: (packageId) => apiRequest(`/packages/${packageId}/strip-view`),
  getPlannedVsActual: (packageId) =>
    apiRequest(`/packages/${packageId}/planned-vs-actual`),
  getStuckStretches: (packageId) =>
    apiRequest(`/packages/${packageId}/stuck-stretches`),
  uploadPlans: (packageId, payload) =>
    apiRequest(`/packages/${packageId}/plans`, {
      method: 'POST',
      body: payload
    }),

  getRfis: (filters = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        params.set(k, String(v));
      }
    });
    const qs = params.toString();
    return apiRequest(`/rfis${qs ? `?${qs}` : ''}`);
  },
  getRfiDetail: (id) => apiRequest(`/rfis/${id}`),
  getRfiAudit: (id) => apiRequest(`/rfis/${id}/audit`),
  createRfi: (payload) =>
    apiRequest('/rfis', { method: 'POST', body: payload }),
  transitionRfi: (id, payload) =>
    apiRequest(`/rfis/${id}/transition`, { method: 'POST', body: payload }),
  resubmitRfi: (id, payload = {}) =>
    apiRequest(`/rfis/${id}/resubmit`, { method: 'POST', body: payload }),
  revokeRfi: (id, payload) =>
    apiRequest(`/rfis/${id}/revoke`, { method: 'POST', body: payload }),

  createPackage: (payload) =>
    apiRequest('/admin/packages', { method: 'POST', body: payload }),
  updatePackage: (id, payload) =>
    apiRequest(`/admin/packages/${id}`, { method: 'PATCH', body: payload }),
  updateLayer: (id, payload) =>
    apiRequest(`/admin/layers/${id}`, { method: 'PATCH', body: payload }),
  getUsers: () => apiRequest('/admin/users'),
  createUser: (payload) =>
    apiRequest('/admin/users', { method: 'POST', body: payload })
};
