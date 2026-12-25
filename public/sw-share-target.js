const SHARE_CACHE_NAME = 'klasvault-share-target-v1';
const SHARE_INDEX_KEY = '/_kv-share-target-index.json';

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname !== '/share-target' || event.request.method !== 'POST') {
    return;
  }

  event.respondWith(
    (async () => {
      try {
        const formData = await event.request.formData();
        const sharedTitle = String(formData.get('title') || '').trim();
        const sharedText = String(formData.get('text') || '').trim();
        const rawFiles = formData.getAll('handout');
        const files = rawFiles.filter(
          (entry) => entry && typeof entry === 'object' && typeof entry.arrayBuffer === 'function'
        );

        const cache = await caches.open(SHARE_CACHE_NAME);
        const manifestEntries = [];

        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const itemKey = `/_kv-shared-file-${Date.now()}-${i}`;
          const headers = new Headers({
            'Content-Type': file.type || 'application/octet-stream',
          });
          await cache.put(itemKey, new Response(file, { headers }));
          manifestEntries.push({
            cacheKey: itemKey,
            fileName: file.name || `WhatsApp_Handout_${i + 1}`,
            mimeType: file.type || 'application/octet-stream',
            size: typeof file.size === 'number' ? file.size : 0,
            sharedTitle,
            sharedText,
          });
        }

        if (manifestEntries.length === 0 && sharedText) {
          const textBlob = new Blob([sharedText], { type: 'text/plain;charset=utf-8' });
          const itemKey = `/_kv-shared-file-${Date.now()}-text`;
          await cache.put(
            itemKey,
            new Response(textBlob, { headers: { 'Content-Type': 'text/plain;charset=utf-8' } })
          );
          manifestEntries.push({
            cacheKey: itemKey,
            fileName: `${(sharedTitle || 'WhatsApp_Note').replace(/[^a-zA-Z0-9_-]+/g, '_')}.txt`,
            mimeType: 'text/plain',
            size: textBlob.size,
            sharedTitle,
            sharedText,
          });
        }

        await cache.put(
          SHARE_INDEX_KEY,
          new Response(JSON.stringify({ items: manifestEntries }), {
            headers: { 'Content-Type': 'application/json' },
          })
        );
      } catch {
        // Redirect back cleanly even if share form parsing fails
      }

      return Response.redirect('/?whatsapp-share=1', 303);
    })()
  );
});
