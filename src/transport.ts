export const request = window.fetch.bind(window);
export const openStream = () => new EventSource("/api/stream");
