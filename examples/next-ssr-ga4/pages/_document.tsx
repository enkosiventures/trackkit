import Document, { Html, Head, Main, NextScript } from 'next/document';
import { serializeSSRQueue } from 'trackkit/ssr';

class MyDocument extends Document {
  render() {
    // Events this request's page recorded with createSSRQueue() (see pages/index.tsx).
    // Reading them from page props keeps them scoped to this request; never read
    // a process-wide queue here, because the server is shared by every visitor.
    const ssrEvents = this.props.__NEXT_DATA__.props?.pageProps?.ssrEvents;

    return (
      <Html lang="en">
        <Head />
        <body>
          <Main />

          {/* Before NextScript, so window.__TRACKKIT_SSR_QUEUE__ exists when the client SDK starts */}
          {Array.isArray(ssrEvents) && ssrEvents.length > 0 && (
            <div
              id="trackkit-ssr"
              dangerouslySetInnerHTML={{
                // serializeSSRQueue escapes </script> breakouts and other XSS vectors
                __html: serializeSSRQueue(ssrEvents),
              }}
            />
          )}

          <NextScript />
        </body>
      </Html>
    );
  }
}

export default MyDocument;
