/**
 * @jest-environment jsdom
 */
/*
 * Copyright 2021 The Android Open Source Project
 *
 * Licensed under the Apache License, Version 2.0 (the "License")
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import "@testing-library/jest-dom";
import React from "react";
import { render, fireEvent, screen, waitFor, act } from "@testing-library/react";
import withMouseKeyHandler from "../src/components/emulator/views/event_handler";
import * as Proto from "../src/proto/emulator_controller_pb";

class FakeEmulator extends React.Component {
  render() {
    return (
      <div
        data-testid="fake"
        style={{ height: "200px", width: "200px", backgroundColor: "#555" }}
      ></div>
    );
  }
}

const fakeTouchEvent = (tp, x, y, force, props = {}) => {
  const event = new TouchEvent(tp, {
    bubbles: true,
    cancelable: true,
    ...props,
  });

  Object.defineProperty(event, "changedTouches", {
    get: () => [
      { clientX: x, clientY: y, radiusX: 4, radiusY: 4, force: force },
    ],
  });
  return event;
};

const TestView = withMouseKeyHandler(FakeEmulator);

describe("The event handler", () => {
  let mockJsep, fakeScreen;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockJsep = {
      send: jest.fn(),
    };

    global.fetch = jest.fn().mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          status: "success",
          hardwareConfig: {
            "hw.lcd.width": "200",
            "hw.lcd.height": "200",
          }
        }),
      })
    );

    const statusUrl = "http:" + "//foo/status";
    render(<TestView statusUrl={statusUrl} jsep={mockJsep} />);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(statusUrl, expect.any(Object));
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    fakeScreen = screen.getByTestId("fake").parentElement;
    Object.defineProperty(fakeScreen, "clientWidth", { configurable: true, get: () => 200 });
    Object.defineProperty(fakeScreen, "clientHeight", { configurable: true, get: () => 200 });

    expect(fakeScreen).toBeInTheDocument();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("Normalizes touch pressure of 1.0 to EV_MAX", () => {
    fireEvent(fakeScreen, fakeTouchEvent("touchstart", 10, 10, 1.0));

    expect(mockJsep.send).toHaveBeenCalledTimes(1);
    const touchEvent = mockJsep.send.mock.calls[0][1];
    expect(touchEvent.getTouchesList()[0].getPressure()).toBe(32767);
  });

  test("Normalizes touch pressure >1.0 to EV_MAX", () => {
    fireEvent(fakeScreen, fakeTouchEvent("touchstart", 10, 10, 10.0));

    expect(mockJsep.send).toHaveBeenCalledTimes(1);
    const touchEvent = mockJsep.send.mock.calls[0][1];
    expect(touchEvent.getTouchesList()[0].getPressure()).toBe(32767);
  });

  test("A touch start event has a minimum value >0.01", () => {
    fireEvent(fakeScreen, fakeTouchEvent("touchstart", 10, 10, 0.0));

    expect(mockJsep.send).toHaveBeenCalledTimes(1);
    const touchEvent = mockJsep.send.mock.calls[0][1];
    expect(touchEvent.getTouchesList()[0].getPressure()).toBeGreaterThanOrEqual(327);
  });

  test("Normalizes touch end event to a pressure of 0.0 to EV_MIN", () => {
    fireEvent(fakeScreen, fakeTouchEvent("touchend", 10, 10, 0.0));

    expect(mockJsep.send).toHaveBeenCalledTimes(1);
    const touchEvent = mockJsep.send.mock.calls[0][1];
    expect(touchEvent.getTouchesList()[0].getPressure()).toBe(0);
  });

  test("Normalizes touch pressure of 0.5 to an integer of of +/- EV_MAX", () => {
    fireEvent(fakeScreen, fakeTouchEvent("touchstart", 10, 10, 0.5));

    expect(mockJsep.send).toHaveBeenCalledTimes(1);
    const touchEvent = mockJsep.send.mock.calls[0][1];
    expect(touchEvent.getTouchesList()[0].getPressure()).toBeGreaterThan(16380);
    expect(touchEvent.getTouchesList()[0].getPressure()).toBeLessThan(16387);
  });

  describe("Out of bounds touch release and multitouch regression tests", () => {
    const fakeMultiTouchEvent = (tp, touches, props = {}) => {
      const event = new TouchEvent(tp, {
        bubbles: true,
        cancelable: true,
        ...props,
      });
      Object.defineProperty(event, "changedTouches", {
        get: () =>
          Array.from(touches, (t) => ({
            identifier: t.identifier,
            clientX: t.x,
            clientY: t.y,
            radiusX: 4,
            radiusY: 4,
            force: t.force ?? 1.0,
          })),
      });
      return event;
    };

    test("Sends pressure=0 release when touchend happens outside container after in-bounds touchstart", () => {
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchstart", [{ identifier: 1, x: 10, y: 10, force: 1.0 }]));
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchend", [{ identifier: 1, x: 250, y: 250, force: 0.0 }]));

      expect(mockJsep.send).toHaveBeenCalledTimes(2);
      const releaseEvent = mockJsep.send.mock.calls[1][1];
      const touches = releaseEvent.getTouchesList();
      expect(touches).toHaveLength(1);
      expect(touches[0].getIdentifier()).toBe(1);
      expect(touches[0].getX()).toBe(10);
      expect(touches[0].getY()).toBe(10);
      expect(touches[0].getPressure()).toBe(0);
    });

    test("Sends pressure=0 release when touchcancel happens outside container after in-bounds touchstart", () => {
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchstart", [{ identifier: 2, x: 20, y: 30, force: 1.0 }]));
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchcancel", [{ identifier: 2, x: -10, y: -10, force: 0.0 }]));

      expect(mockJsep.send).toHaveBeenCalledTimes(2);
      const cancelEvent = mockJsep.send.mock.calls[1][1];
      const touches = cancelEvent.getTouchesList();
      expect(touches).toHaveLength(1);
      expect(touches[0].getIdentifier()).toBe(2);
      expect(touches[0].getX()).toBe(20);
      expect(touches[0].getY()).toBe(30);
      expect(touches[0].getPressure()).toBe(0);
    });

    test("Sends pressure=0 release at last valid position when touchend occurs on a pillarbox black bar", () => {
      Object.defineProperty(fakeScreen, "clientWidth", { configurable: true, get: () => 400 });
      Object.defineProperty(fakeScreen, "clientHeight", { configurable: true, get: () => 200 });

      fireEvent(fakeScreen, fakeMultiTouchEvent("touchstart", [{ identifier: 3, x: 200, y: 100, force: 1.0 }]));
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchmove", [{ identifier: 3, x: 250, y: 120, force: 1.0 }]));
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchend", [{ identifier: 3, x: 50, y: 120, force: 0.0 }]));

      expect(mockJsep.send).toHaveBeenCalledTimes(3);
      const releaseEvent = mockJsep.send.mock.calls[2][1];
      const touches = releaseEvent.getTouchesList();
      expect(touches).toHaveLength(1);
      expect(touches[0].getIdentifier()).toBe(3);
      expect(touches[0].getX()).toBe(150);
      expect(touches[0].getY()).toBe(120);
      expect(touches[0].getPressure()).toBe(0);
    });

    test("Ignores touch that started outside bounds on both touchend and touchcancel", () => {
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchstart", [{ identifier: 4, x: 250, y: 250, force: 1.0 }]));
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchend", [{ identifier: 4, x: 260, y: 260, force: 0.0 }]));
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchcancel", [{ identifier: 4, x: -10, y: -10, force: 0.0 }]));

      expect(mockJsep.send).not.toHaveBeenCalled();
    });

    test("Multitouch: releasing one finger outside bounds does not release other active fingers", () => {
      fireEvent(
        fakeScreen,
        fakeMultiTouchEvent("touchstart", [
          { identifier: 1, x: 10, y: 10, force: 1.0 },
          { identifier: 2, x: 50, y: 50, force: 1.0 },
        ])
      );
      // Finger 1 lifts outside bounds; finger 2 stays down
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchend", [{ identifier: 1, x: 250, y: 250, force: 0.0 }]));

      expect(mockJsep.send).toHaveBeenCalledTimes(2);
      const release1 = mockJsep.send.mock.calls[1][1].getTouchesList();
      expect(release1).toHaveLength(1);
      expect(release1[0].getIdentifier()).toBe(1);
      expect(release1[0].getX()).toBe(10);
      expect(release1[0].getY()).toBe(10);
      expect(release1[0].getPressure()).toBe(0);

      // Finger 2 continues moving inside, then cancels outside
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchmove", [{ identifier: 2, x: 60, y: 60, force: 1.0 }]));
      fireEvent(fakeScreen, fakeMultiTouchEvent("touchcancel", [{ identifier: 2, x: -5, y: -5, force: 0.0 }]));

      expect(mockJsep.send).toHaveBeenCalledTimes(4);
      const move2 = mockJsep.send.mock.calls[2][1].getTouchesList();
      expect(move2).toHaveLength(1);
      expect(move2[0].getIdentifier()).toBe(2);
      expect(move2[0].getPressure()).toBeGreaterThan(0);

      const release2 = mockJsep.send.mock.calls[3][1].getTouchesList();
      expect(release2).toHaveLength(1);
      expect(release2[0].getIdentifier()).toBe(2);
      expect(release2[0].getX()).toBe(60);
      expect(release2[0].getY()).toBe(60);
      expect(release2[0].getPressure()).toBe(0);
    });
  });
});
