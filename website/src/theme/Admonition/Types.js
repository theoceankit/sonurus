import React from 'react';
import clsx from 'clsx';
import DefaultAdmonitionTypes from '@theme-original/Admonition/Types';
import AppIcon from '@site/src/components/AppIcon';
import HeartSvg from '@site/src/icons/heart.svg';

// :::heart — a kind word to the reader, in the accent colour: a heart beside the
// text, and a small heading above it when one is given (:::heart[Title]).
// The keyword is registered in docusaurus.config.js.
function HeartAdmonition({children, className, title}) {
  return (
    <div
      className={clsx(
        'theme-admonition',
        'theme-admonition-heart',
        'alert',
        'alert--heart',
        className,
      )}>
      <AppIcon svg={HeartSvg} size={16} className="admonition-heart-icon" />
      <div className="admonition-heart-content">
        {title && <div className="admonition-heart-title">{title}</div>}
        {children}
      </div>
    </div>
  );
}

export default {
  ...DefaultAdmonitionTypes,
  heart: HeartAdmonition,
};
