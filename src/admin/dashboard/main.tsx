import './studio.css';
import {mount} from './studio';

void mount(window,window.fetch.bind(window));
