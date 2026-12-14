import { describe, expect, it } from 'vitest';
import { isValidProviderEndpoint } from '../provider-config';

describe('isValidProviderEndpoint', () => {
  it.each([
    'https://api.example.com/v1',
    'https://api.example.com',
    'http://localhost:8000/v1',
    'http://127.0.0.1:1234/v1/chat',
    'http://10.0.0.8:11434/v1',
    'https://gateway.example.com/custom/path?api-version=1',
  ])('接受有效的 HTTP(S) 端点：%s', (endpoint) => {
    expect(isValidProviderEndpoint(endpoint)).toBe(true);
  });

  it.each([
    '',
    '   ',
    'localhost:8000/v1',
    'api.example.com/v1',
    'ftp://api.example.com/v1',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'http://',
    'https://user:secret@api.example.com/v1',
  ])('拒绝无效或含凭据的端点：%s', (endpoint) => {
    expect(isValidProviderEndpoint(endpoint)).toBe(false);
  });
});
