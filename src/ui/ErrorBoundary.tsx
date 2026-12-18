import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * 工具页兜底：某个工具渲染时抛异常，只坏这一页，侧栏与导航照常能用。
 *
 * 以前没有这一层，任何一处 throw 都是整页白屏，只能重启软件。现在收成一张卡片：
 * 说明、错误原文、技术细节，加上「重新加载本页 / 重启界面 / 复制错误」三个出口。
 * 外层用 key={activeId} 挂载，切到别的工具就自动复位。
 */
type Props = { children: ReactNode };
type State = { error: Error | null; stack: string };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, stack: '' };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 完整栈留在控制台（WebView 调试口能翻），卡片上只给用户看必要信息
    console.error('[UrbanSafe] 工具页异常', error, info.componentStack);
    this.setState({ stack: info.componentStack ?? '' });
  }

  private reset = () => this.setState({ error: null, stack: '' });

  private copy = () => {
    const { error, stack } = this.state;
    const text = [String(error ?? ''), stack].filter(Boolean).join('\n\n');
    navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  render() {
    const { error, stack } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="canvas-inner">
        <div className="card err-card" role="alert">
          <div className="err-card-title">这个工具页出错了</div>
          <div className="err-card-msg">{error.message || String(error)}</div>
          <div className="err-card-hint">
            数据没丢，库里的记录都还在。点「重新加载本页」多半就好；实在不行切到别的工具再回来。
          </div>
          <div className="err-card-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={this.reset}>
              重新加载本页
            </button>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() => window.location.reload()}
            >
              重启界面
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={this.copy}>
              复制错误
            </button>
          </div>
          <details className="err-card-detail">
            <summary>技术细节</summary>
            <pre>
              {String(error)}
              {stack}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}