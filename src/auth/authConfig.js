export const msalConfig = {
  auth: {
    clientId: 'f4649e01-7c00-438f-bc62-4a3370923c6c',
    authority: 'https://login.microsoftonline.com/a7cf7fea-aba1-434b-bb71-a2dba8ee2cfc',
    redirectUri: window.location.origin,
  },
  cache: {
    cacheLocation: 'sessionStorage',
    storeAuthStateInCookie: false,
  },
};

export const loginRequest = {
  scopes: ['User.Read'],
};

// Replace with your API Gateway URL after deployment
export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';
