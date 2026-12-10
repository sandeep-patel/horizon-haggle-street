/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Bot Player Scripts v8

import {Component, component, editor, property} from 'meta/worlds';

@component()
export class WorldsBotPlayerIdentity extends Component {
  @property({isNetworked: true})
  @editor({show: false})
  isBot: boolean = false;
}
