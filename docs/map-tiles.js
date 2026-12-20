function mercatorY(latitude) {
  return (1 - Math.asinh(Math.tan(latitude * Math.PI / 180)) / Math.PI) / 2;
}

export function worldTiles({ latitude, longitude, radius, metresPerDegree }) {
  const latDelta = radius / metresPerDegree;
  const lonDelta = latDelta / Math.cos(latitude * Math.PI / 180);
  const left = (longitude + 180 - lonDelta) / 360;
  const right = (longitude + 180 + lonDelta) / 360;
  const top = mercatorY(latitude + latDelta);
  const bottom = mercatorY(latitude - latDelta);
  const zoom = Math.min(17, Math.max(0, Math.round(Math.log2(2 / Math.max(right - left, bottom - top)))));
  const extent = 2 ** zoom;
  const width = right - left;
  const height = bottom - top;
  const pictures = [];
  for (let y = Math.floor(top * extent); y < Math.ceil(bottom * extent); y++) {
    for (let x = Math.floor(left * extent); x < Math.ceil(right * extent); x++) {
      const wrapped = ((x % extent) + extent) % extent;
      const image = document.createElement('img');
      image.alt = '';
      image.decoding = 'async';
      image.style.left = (x / extent - left) / width * 100 + '%';
      image.style.top = (y / extent - top) / height * 100 + '%';
      image.style.width = 100 / (width * extent) + '%';
      image.style.height = 100 / (height * extent) + '%';
      image.src = 'https://tile.openstreetmap.org/' + zoom + '/' + wrapped + '/' + y + '.png';
      pictures.push(image);
    }
  }
  return pictures;
}
