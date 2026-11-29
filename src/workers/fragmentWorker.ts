import { generateVoronoiTemplate, type VoronoiTemplate } from '../physics/VoronoiFracture';

export interface FragmentWorkerRequest {
  id: number;
  width: number;
  height: number;
  count: number;
  relaxation: number;
  seed: number;
}

export interface FragmentWorkerResponse {
  id: number;
  template: VoronoiTemplate;
}

self.addEventListener('message', (event: MessageEvent<FragmentWorkerRequest>) => {
  const { id, width, height, count, relaxation, seed } = event.data;
  const template = generateVoronoiTemplate({
    width,
    height,
    count,
    relaxation,
    seed,
  });
  const response: FragmentWorkerResponse = { id, template };
  self.postMessage(response);
});
