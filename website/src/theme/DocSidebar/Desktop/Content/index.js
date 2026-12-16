import React from 'react';
import Content from '@theme-original/DocSidebar/Desktop/Content';
import SearchBar from '@theme/SearchBar';

// Search stands at the top of the sidebar on a wide screen, over the pages it
// finds; the navbar keeps its own field for a narrow screen, where the sidebar
// is a drawer (custom.css hides one or the other).
export default function ContentWrapper(props) {
  return (
    <>
      <div className="sidebar-search">
        <SearchBar />
      </div>
      <Content {...props} />
    </>
  );
}
