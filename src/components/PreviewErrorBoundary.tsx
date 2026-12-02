import { Component, type ReactNode } from 'react';

export default class PreviewErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="preview-message" role="alert">
        <h3>暂时无法渲染这个文件</h3>
        <button onClick={() => this.setState({ failed: false })}>重新加载</button>
      </div>
    );
  }
}
