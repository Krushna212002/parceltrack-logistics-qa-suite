import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3100';

export const options = {
  stages: [
    { duration: '10s', target: 50 },
    { duration: '15s', target: 50 },
    { duration: '5s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};

export function setup() {
  const loginRes = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({
      email: 'dispatch@sahyadrielec.in',
      password: 'Merchant@123',
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  check(loginRes, {
    'setup login status is 200': (r) => r.status === 200,
  });
  return { token: loginRes.json('token') };
}

export default function (data) {
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${data.token}`,
  };

  // 1. Public AWB tracking
  const trackRes = http.get(`${BASE_URL}/api/track/PTK2026100001`);
  check(trackRes, {
    'public track 200': (r) => r.status === 200,
  });

  // 2. Rate engine calculation
  const rateRes = http.post(
    `${BASE_URL}/api/rates/calculate`,
    JSON.stringify({
      originPincode: '411001',
      destPincode: '560001',
      actualWeightKg: 1.2,
      lengthCm: 30,
      widthCm: 25,
      heightCm: 20,
      paymentMode: 'PREPAID',
      codAmount: 0,
    }),
    { headers: authHeaders }
  );
  check(rateRes, {
    'rate calculate 200': (r) => r.status === 200,
  });

  // 3. Authenticated merchant shipments list
  const listRes = http.get(`${BASE_URL}/api/shipments`, { headers: authHeaders });
  check(listRes, {
    'shipments list 200': (r) => r.status === 200,
  });

  sleep(0.2);
}

export function handleSummary(data) {
  const reqs = data.metrics.http_reqs?.values?.count ?? 0;
  const failRate = ((data.metrics.http_req_failed?.values?.rate ?? 0) * 100).toFixed(3);
  const p95 = (data.metrics.http_req_duration?.values?.['p(95)'] ?? 0).toFixed(2);
  const avg = (data.metrics.http_req_duration?.values?.avg ?? 0).toFixed(2);

  const markdown = [
    '## ParcelTrack OMS k6 Load Test Summary (50 VUs)',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Total HTTP Requests | ${reqs} |`,
    `| Error Rate | ${failRate}% |`,
    `| Avg Response Time | ${avg} ms |`,
    `| p95 Response Time | ${p95} ms |`,
    '',
  ].join('\n');

  return {
    'reports/k6-summary.md': markdown,
  };
}
