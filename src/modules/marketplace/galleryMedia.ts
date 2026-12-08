// The Work Gallery keeps photos and videos in the same table (marketplace_images); the file type tells them apart.
export const MAX_GALLERY_PHOTOS = 10;
export const MAX_GALLERY_VIDEOS = 5;

export const isVideoUrl = (url: string): boolean => /\.(mp4|webm|mov)(\?|$)/i.test(url);
