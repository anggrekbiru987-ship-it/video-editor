export type YouTubePrivacyStatus = 'private' | 'unlisted' | 'public';

export interface YouTubeUploadMetadata {
  title: string;
  description: string;
  privacyStatus: YouTubePrivacyStatus;
  tags?: string[];
}

export interface YouTubeUploadResult {
  id: string;
  url: string;
  title: string;
  privacyStatus: YouTubePrivacyStatus;
}

export class YouTubeUploadError extends Error {
  public readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'YouTubeUploadError';
    this.status = status;
  }
}

function parseGoogleApiError(rawText: string, status: number): string {
  try {
    const parsed = JSON.parse(rawText) as {
      error?: {
        message?: string;
        errors?: { reason?: string; message?: string }[];
      };
    };
    const reason = parsed.error?.errors?.[0]?.reason;
    const message = parsed.error?.message || parsed.error?.errors?.[0]?.message;

    if (status === 401 || reason === 'authError') {
      return 'Sesi akun Google berakhir atau belum memiliki izin YouTube. Silakan masuk kembali.';
    }
    if (reason === 'youtubeSignupRequired') {
      return 'Akun Google ini belum memiliki channel YouTube. Buat channel di YouTube terlebih dahulu, lalu coba lagi.';
    }
    if (reason === 'quotaExceeded') {
      return 'Kuota upload harian YouTube API sedang penuh. Coba lagi nanti atau unduh video untuk diunggah manual.';
    }
    if (reason === 'accessNotConfigured' || status === 403) {
      return (
        message ||
        'Akses YouTube Data API v3 belum aktif atau ditolak untuk proyek ini. Pastikan akun memiliki izin upload.'
      );
    }
    if (message) return message;
  } catch {
    // ignore JSON parse errors
  }

  if (status === 401) {
    return 'Sesi akun Google berakhir. Silakan masuk kembali dengan Google.';
  }
  if (status === 403) {
    return 'Upload ke YouTube ditolak. Pastikan akun Google memiliki channel YouTube dan izin upload aktif.';
  }
  return `Gagal mengunggah video ke YouTube (kode ${status}).`;
}

export async function uploadVideoToYouTube(params: {
  accessToken: string;
  blob: Blob;
  metadata: YouTubeUploadMetadata;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}): Promise<YouTubeUploadResult> {
  const { accessToken, blob, metadata, onProgress, signal } = params;
  const cleanTitle = metadata.title.trim().slice(0, 100);
  if (!cleanTitle) {
    throw new YouTubeUploadError('Judul video wajib diisi sebelum diunggah ke YouTube.', 400);
  }
  const contentType = blob.type || 'video/webm';

  // Step 1: Initiate YouTube Resumable Upload session
  const initResp = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(blob.size),
        'X-Upload-Content-Type': contentType,
      },
      body: JSON.stringify({
        snippet: {
          title: cleanTitle,
          description: metadata.description.trim().slice(0, 5000),
          categoryId: '22',
          ...(metadata.tags && metadata.tags.length > 0 ? { tags: metadata.tags } : {}),
        },
        status: {
          privacyStatus: metadata.privacyStatus,
          selfDeclaredMadeForKids: false,
        },
      }),
    }
  );

  if (!initResp.ok) {
    const errText = await initResp.text();
    throw new YouTubeUploadError(parseGoogleApiError(errText, initResp.status), initResp.status);
  }

  const uploadUrl = initResp.headers.get('Location');
  if (!uploadUrl) {
    throw new YouTubeUploadError(
      'YouTube tidak mengembalikan URL sesi upload. Coba lagi dalam beberapa saat.',
      500
    );
  }

  // Step 2: Upload binary video blob with real XHR progress tracking
  const uploaded = await new Promise<{ id?: string; snippet?: { title?: string } }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', contentType);

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Upload dibatalkan.', 'AbortError'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        try {
          resolve(JSON.parse(xhr.responseText || '{}'));
        } catch {
          resolve({});
        }
      } else {
        reject(new YouTubeUploadError(parseGoogleApiError(xhr.responseText, xhr.status), xhr.status));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(
        new YouTubeUploadError(
          'Koneksi terputus saat mengunggah video ke YouTube. Periksa internet kamu lalu coba lagi.',
          0
        )
      );
    };

    xhr.send(blob);
  });

  if (!uploaded.id) {
    throw new YouTubeUploadError(
      'Video terkirim tetapi ID YouTube tidak ditemukan pada respons server.',
      500
    );
  }

  return {
    id: uploaded.id,
    url: `https://www.youtube.com/watch?v=${uploaded.id}`,
    title: uploaded.snippet?.title || cleanTitle,
    privacyStatus: metadata.privacyStatus,
  };
}
